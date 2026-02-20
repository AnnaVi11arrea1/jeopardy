const express = require('express');
const router = express.Router();
const db = require('../db');
const { listModels, generateBoard, generateFinalJeopardy, generateClue } = require('../ollama');
const { importFromSheet } = require('../sheets');

// GET /api/games/ollama/models — MUST be before /:id routes
router.get('/ollama/models', async (req, res) => {
    const models = await listModels();
    res.json(models);
});

// POST /api/games/import — MUST be before /:id routes
router.post('/import', async (req, res) => {
    const { sheetUrl, gameName, model } = req.body;
    if (!sheetUrl || !gameName || !model) {
        return res.status(400).json({ error: 'sheetUrl, gameName, and model are required' });
    }

    // Server-Sent Events for progress streaming
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    const send = (event, data) => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
        send('progress', { message: 'Fetching Google Sheet...' });
        const questions = await importFromSheet(sheetUrl);
        send('progress', { message: `Found ${questions.length} questions. Asking Ollama to organize them...` });

        const categories = await generateBoard(model, questions, (message, done, total) => {
            send('progress', { message, done, total });
        });

        send('progress', { message: 'Saving to database...' });
        const gameId = db.createGame(gameName, `Imported from Google Sheets. ${questions.length} questions.`);

        for (let i = 0; i < categories.length; i++) {
            const cat = categories[i];
            const catId = db.createCategory(gameId, cat.name, i);
            for (const clue of cat.clues) {
                db.createQuestion(catId, clue.value, clue.clue, clue.answer, clue.originalQuestion, clue.isDailyDouble || false);
            }
        }

        // Generate Final Jeopardy suggestion
        send('progress', { message: 'Generating Final Jeopardy...' });
        const finalCat = categories[0];
        const fjResult = await generateFinalJeopardy(model, finalCat.name, finalCat.clues.map(c => ({ answer: c.answer })));

        send('done', {
            gameId,
            gameName,
            categories: categories.map(c => c.name),
            finalJeopardy: fjResult
        });
        res.end();
    } catch (err) {
        send('error', { message: err.message });
        res.end();
    }
});

// GET /api/games — list all
router.get('/', (req, res) => {
    res.json(db.listGames());
});

// GET /api/games/:id — full game with categories + questions
router.get('/:id', (req, res) => {
    const game = db.getGame(req.params.id);
    if (!game) return res.status(404).json({ error: 'Game not found' });
    res.json(game);
});

// DELETE /api/games/:id
router.delete('/:id', (req, res) => {
    db.deleteGame(req.params.id);
    res.json({ success: true });
});

// POST /api/games/:gameId/regen-clue/:questionId
// Body: { model } for Ollama regen, OR { clue } for manual save
router.post('/:gameId/regen-clue/:questionId', async (req, res) => {
    const q = db.getQuestion(req.params.questionId);
    if (!q) return res.status(404).json({ error: 'Question not found' });

    const { model, clue } = req.body;

    if (clue) {
        // Manual edit save
        db.updateQuestion(q.id, clue);
        return res.json({ clue });
    }

    if (!model) return res.status(400).json({ error: 'model or clue required' });

    try {
        const newClue = await generateClue(model, q.original_question, q.answer, q.value);
        db.updateQuestion(q.id, newClue);
        res.json({ clue: newClue });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// POST /api/games/:id/sessions — start a game session
router.post('/:id/sessions', (req, res) => {
    const { teams } = req.body;
    if (!teams || !Array.isArray(teams) || teams.length < 2) {
        return res.status(400).json({ error: 'Need at least 2 teams' });
    }
    const sessionId = db.createSession(req.params.id, teams);
    res.json({ sessionId });
});

module.exports = router;
