require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const os = require('os');
const db = require('./db');
const { getGame } = require('./db');
const { judgeAnswer } = require('./ollama');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Routes
app.use('/api/games', require('./routes/games'));

// Helper: get all real LAN IPs (skip loopback and virtual/WSL adapters)
function getLANIPs() {
    const interfaces = os.networkInterfaces();
    const ips = [];
    for (const [name, iface] of Object.entries(interfaces)) {
        for (const alias of iface) {
            if (alias.family !== 'IPv4' || alias.internal) continue;
            // Skip WSL/Hyper-V virtual adapters (they use 172.16–172.31)
            const isVirtual = /^172\.(1[6-9]|2\d|3[01])\./.test(alias.address);
            if (!isVirtual) ips.push({ name, address: alias.address });
        }
    }
    return ips;
}

function getLocalIP() {
    const ips = getLANIPs();
    return ips.length > 0 ? ips[0].address : '127.0.0.1';
}

// Track active sessions: sessionId -> { hostSocketId, players: Set<socketId>, finalWagers, finalAnswers }
const activeSessions = new Map();

// ── Socket.io ──────────────────────────────────────────────────────────────────
io.on('connection', (socket) => {
    console.log(`[socket] connect: ${socket.id}`);

    // Join a session room
    socket.on('session:join', ({ sessionId, teamName, isHost }) => {
        const session = db.getSession(sessionId);
        if (!session) {
            socket.emit('error', { message: 'Session not found' });
            return;
        }

        socket.join(sessionId);
        socket.data.sessionId = sessionId;
        socket.data.teamName = teamName;
        socket.data.isHost = isHost;

        if (!activeSessions.has(sessionId)) {
            activeSessions.set(sessionId, {
                hostSocketId: isHost ? socket.id : null,
                players: new Set(),
                finalWagers: {},
                finalAnswers: {},
                activeQuestionId: null,
                teamsAnswered: new Set() // Track teams that have answered for current question
            });
        }

        const sess = activeSessions.get(sessionId);
        sess.players.add(socket.id);

        // Always update hostSocketId when the host (re)connects — fixes refresh bug
        if (isHost) sess.hostSocketId = socket.id;

        // Send full game state to the joining player
        const game = getGame(session.game_id);
        socket.emit('session:state', {
            session,
            game,
            isHost: !!socket.data.isHost  // trust the flag from the URL param
        });

        // Notify others
        socket.to(sessionId).emit('player:joined', { teamName });
        console.log(`[socket] ${teamName} (${isHost ? 'HOST' : 'player'}) joined session ${sessionId}`);
    });

    // Player buzz in
    socket.on('buzz', ({ sessionId }) => {
        const sess = activeSessions.get(sessionId);
        if (!sess || sess.buzzLocked) return;
        sess.buzzLocked = true;
        io.to(sessionId).emit('buzz:winner', {
            socketId: socket.id,
            teamName: socket.data.teamName
        });
    });

    // Host selects a clue
    socket.on('clue:select', ({ sessionId, questionId }) => {
        const sess = activeSessions.get(sessionId);
        if (!sess || socket.id !== sess.hostSocketId) return;

        const question = db.getQuestion(questionId);
        if (!question) return;

        // Look up category name
        const session = db.getSession(sessionId);
        const game = getGame(session.game_id);
        let categoryName = '';
        if (game) {
            const cat = game.categories.find(c => c.id === question.category_id);
            if (cat) categoryName = cat.name;
        }

        // Reset buzz lock and teams answered for new clue
        sess.buzzLocked = false;
        sess.activeQuestionId = questionId;
        sess.teamsAnswered = new Set();

        // Update session state
        db.updateSession(sessionId, { current_clue_id: questionId, phase: 'clue' });

        io.to(sessionId).emit('clue:reveal', {
            questionId: question.id,
            clue: question.clue,
            value: question.value,
            isDailyDouble: question.is_daily_double === 1,
            categoryName,
            answer: null // answer hidden until judged
        });
    });

    // ── Player submits an answer ──
    socket.on('answer:submit', async ({ sessionId, teamIndex, playerAnswer, model }) => {
        const sess = activeSessions.get(sessionId);
        if (!sess || !sess.activeQuestionId) return;

        const session = db.getSession(sessionId);
        const question = db.getQuestion(sess.activeQuestionId);
        if (!session || !question) return;

        // Prevent duplicate submissions from same team
        if (sess.teamsAnswered.has(teamIndex)) return;
        
        // Prevent multiple submissions while judging
        if (sess.judging) return;
        sess.judging = true;

        // Notify room that judging is happening
        io.to(sessionId).emit('answer:judging', { teamIndex, teamName: session.teams[teamIndex]?.name });

        try {
            const judgeModel = model || 'llama3.2:latest';
            const result = await judgeAnswer(judgeModel, question.clue, question.answer, playerAnswer);

            const teams = session.teams;
            const team = teams[teamIndex];
            
            // Mark that this team has answered for this question
            sess.teamsAnswered.add(teamIndex);
            
            // Only award points if correct
            if (team && result.correct) {
                team.score = (team.score || 0) + question.value;
            }

            const boardState = session.board_state;
            let questionAnswered = false;

            // If correct, mark question as answered
            if (result.correct) {
                boardState[question.id] = {
                    answered: true,
                    answeredBy: team?.name || null,
                    correct: true
                };
                questionAnswered = true;
            } else {
                // If wrong, check if there are more teams that haven't answered yet
                const teamsRemaining = teams.filter((_, i) => !sess.teamsAnswered.has(i));
                
                if (teamsRemaining.length > 0) {
                    // More teams to try - show next team prompt instead of closing
                    sess.judging = false;
                    io.to(sessionId).emit('answer:wrong_next', {
                        questionId: question.id,
                        teamIndex,
                        teamName: team?.name,
                        nextTeams: teamsRemaining.map((t, idx) => ({ name: t.name, index: teams.indexOf(t) }))
                    });
                    return;
                } else {
                    // No teams left - mark question as answered
                    boardState[question.id] = {
                        answered: true,
                        answeredBy: team?.name || null,
                        correct: false
                    };
                    questionAnswered = true;
                }
            }

            db.updateSession(sessionId, {
                teams,
                board_state: boardState,
                phase: 'board',
                current_clue_id: questionAnswered ? null : sess.activeQuestionId
            });

            sess.activeQuestionId = questionAnswered ? null : sess.activeQuestionId;
            sess.judging = false;

            io.to(sessionId).emit('answer:result', {
                questionId: question.id,
                answer: question.answer,
                correct: result.correct,
                feedback: result.feedback,
                teamIndex,
                teamName: team?.name,
                teams,
                boardState,
                questionAnswered
            });
        } catch (err) {
            sess.judging = false;
            console.error('answer:submit error:', err);
            socket.emit('error', { message: 'Judging failed: ' + err.message });
        }
    });

    // Host judges an answer (correct or wrong)
    socket.on('answer:judge', ({ sessionId, teamIndex, correct, wager }) => {
        const sess = activeSessions.get(sessionId);
        if (!sess || socket.id !== sess.hostSocketId) return;

        const session = db.getSession(sessionId);
        const question = db.getQuestion(sess.activeQuestionId);
        if (!session || !question) return;

        const teams = session.teams;
        const team = teams[teamIndex];
        if (!team) return;

        const delta = wager !== undefined ? wager : question.value;
        team.score = (team.score || 0) + (correct ? delta : -delta);

        // Mark question answered
        const boardState = session.board_state;
        boardState[question.id] = { answered: true, answeredBy: team.name, correct };

        db.updateSession(sessionId, {
            teams,
            board_state: boardState,
            phase: 'board',
            current_clue_id: null
        });

        // Reveal the answer to all players
        io.to(sessionId).emit('answer:result', {
            questionId: question.id,
            answer: question.answer,
            correct,
            teamIndex,
            teamName: team.name,
            teams,
            boardState
        });
    });

    // Skip/pass a clue (no one answered)
    socket.on('clue:skip', ({ sessionId }) => {
        const sess = activeSessions.get(sessionId);
        if (!sess || socket.id !== sess.hostSocketId) return;

        const session = db.getSession(sessionId);
        const question = db.getQuestion(sess.activeQuestionId);
        if (!session || !question) return;

        const boardState = session.board_state;
        boardState[question.id] = { answered: true, answeredBy: null, correct: false };
        db.updateSession(sessionId, { board_state: boardState, phase: 'board', current_clue_id: null });

        io.to(sessionId).emit('clue:skipped', {
            questionId: question.id,
            answer: question.answer,
            boardState
        });
    });

    // Start Final Jeopardy
    socket.on('final:start', ({ sessionId, question, answer }) => {
        const sess = activeSessions.get(sessionId);
        if (!sess || socket.id !== sess.hostSocketId) return;

        db.updateSession(sessionId, {
            phase: 'final',
            final_question: question,
            final_answer: answer
        });
        sess.finalWagers = {};
        sess.finalAnswers = {};

        io.to(sessionId).emit('final:begin', { question });
    });

    // Team submits Final Jeopardy wager
    socket.on('final:wager', ({ sessionId, teamIndex, wager }) => {
        const sess = activeSessions.get(sessionId);
        if (!sess) return;
        sess.finalWagers[teamIndex] = wager;
        io.to(sessionId).emit('final:wager-received', { teamIndex });
    });

    // Team submits Final Jeopardy answer
    socket.on('final:answer', ({ sessionId, teamIndex, answer }) => {
        const sess = activeSessions.get(sessionId);
        if (!sess) return;
        sess.finalAnswers[teamIndex] = answer;
        io.to(sessionId).emit('final:answer-received', { teamIndex });
    });

    // Host reveals Final Jeopardy results
    socket.on('final:reveal', ({ sessionId, judgements }) => {
        const sess = activeSessions.get(sessionId);
        if (!sess || socket.id !== sess.hostSocketId) return;

        const session = db.getSession(sessionId);
        if (!session) return;

        const teams = session.teams;
        for (const { teamIndex, correct } of judgements) {
            const wager = sess.finalWagers[teamIndex] || 0;
            teams[teamIndex].score = (teams[teamIndex].score || 0) + (correct ? wager : -wager);
        }

        db.updateSession(sessionId, { teams, phase: 'ended' });

        const winner = teams.reduce((a, b) => (b.score > a.score ? b : a), teams[0]);
        io.to(sessionId).emit('game:end', {
            teams,
            winner: winner.name,
            answers: sess.finalAnswers,
            wagers: sess.finalWagers
        });
    });

    socket.on('disconnect', () => {
        const { sessionId, teamName } = socket.data;
        if (sessionId && activeSessions.has(sessionId)) {
            const sess = activeSessions.get(sessionId);
            sess.players.delete(socket.id);
            socket.to(sessionId).emit('player:left', { teamName });
        }
        console.log(`[socket] disconnect: ${socket.id}`);
    });
});

// GET /api/network-info
app.get('/api/network-info', (req, res) => {
    const ips = getLANIPs();
    res.json({ ip: ips.length > 0 ? ips[0].address : getLocalIP(), ips, port: PORT });
});

server.listen(PORT, '0.0.0.0', () => {
    const ips = getLANIPs();
    console.log(`\n🎯 Jeopardy server running!`);
    console.log(`   Local:   http://localhost:${PORT}`);
    if (ips.length === 0) {
        console.log(`   Network: (no LAN adapters found)`);
    } else {
        console.log(`   Share ONE of these with other players on your network:`);
        for (const { name, address } of ips) {
            console.log(`   ➜  http://${address}:${PORT}  (${name})`);
        }
    }
    console.log('');
});
