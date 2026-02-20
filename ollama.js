require('dotenv').config();
const fetch = require('node-fetch');

const OLLAMA_BASE = process.env.OLLAMA_BASE_URL || 'http://localhost:11434';

async function listModels() {
    try {
        const res = await fetch(`${OLLAMA_BASE}/api/tags`);
        const data = await res.json();
        return (data.models || []).map(m => m.name);
    } catch (e) {
        console.error('Ollama not reachable:', e.message);
        return [];
    }
}

async function ollamaGenerate(model, prompt) {
    const res = await fetch(`${OLLAMA_BASE}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, prompt, stream: false })
    });
    const data = await res.json();
    return data.response ? data.response.trim() : '';
}

/**
 * Rank questions by difficulty (1=easy, 5=hard).
 * Returns array of { index, difficulty }.
 */
async function rankDifficulty(model, questions) {
    const questionList = questions
        .map((q, i) => `${i}. Q: ${q.question} A: ${q.answer}`)
        .join('\n');

    const prompt = `You are a trivia difficulty expert. Rate each question from 1 (very easy) to 5 (very hard) based on how much knowledge is required to answer it.

Return ONLY a valid JSON array, no other text. Format exactly:
[{"index":0,"difficulty":3},{"index":1,"difficulty":1},...]

Questions to rate:
${questionList}`;

    try {
        const raw = await ollamaGenerate(model, prompt);
        // Extract JSON array from response
        const match = raw.match(/\[[\s\S]*\]/);
        if (!match) throw new Error('No JSON array found');
        return JSON.parse(match[0]);
    } catch (e) {
        console.error('Difficulty ranking failed:', e.message);
        // Default: assign sequential difficulties
        return questions.map((_, i) => ({ index: i, difficulty: (i % 5) + 1 }));
    }
}

/**
 * Group a flat list of Q&A into 5 categories by topic similarity.
 * Returns { categoryName: [{ question, answer }] }
 */
async function groupIntoCategories(model, questions, categoryCount = 5) {
    const questionList = questions
        .map((q, i) => `${i}. ${q.question}`)
        .join('\n');

    const prompt = `You are a Jeopardy show producer. Group these trivia questions into exactly ${categoryCount} thematic categories.

Return ONLY a valid JSON object, no other text. Format exactly:
{"CATEGORY NAME": [0, 3, 7], "ANOTHER CATEGORY": [1, 2, 5], ...}

Rules:
- You MUST return exactly ${categoryCount} keys (categories).
- Keys are short, uppercase Jeopardy-style category names (2-4 words max).
- Every question index (0 to ${questions.length - 1}) must appear in exactly one category.
- Try to make categories roughly equal in size (each should have at least ${Math.floor(questions.length / categoryCount)} questions).

Questions:
${questionList}`;

    let result = {};
    try {
        const raw = await ollamaGenerate(model, prompt);
        const match = raw.match(/\{[\s\S]*\}/);
        if (!match) throw new Error('No JSON object found');
        const grouping = JSON.parse(match[0]);

        for (const [catName, indices] of Object.entries(grouping)) {
            result[catName] = indices.map(i => questions[i]).filter(Boolean);
        }
    } catch (e) {
        console.error('Grouping failed, using fallback:', e.message);
        result = {}; // will be padded below
    }

    // ── Enforce exactly categoryCount categories ──
    // If too few came back, split the largest ones until we have enough
    while (Object.keys(result).length < categoryCount) {
        const entries = Object.entries(result).sort((a, b) => b[1].length - a[1].length);
        if (entries.length === 0) {
            // Complete fallback — nothing was grouped at all
            const chunkSize = Math.ceil(questions.length / categoryCount);
            for (let i = 0; i < categoryCount; i++) {
                result[`Category ${i + 1}`] = questions.slice(i * chunkSize, (i + 1) * chunkSize);
            }
            break;
        }
        const [bigName, bigItems] = entries[0];
        if (bigItems.length < 2) break; // can't split further
        const half = Math.ceil(bigItems.length / 2);
        result[bigName] = bigItems.slice(0, half);
        result[`${bigName} II`] = bigItems.slice(half);
    }

    // If too many came back, merge the smallest two
    while (Object.keys(result).length > categoryCount) {
        const entries = Object.entries(result).sort((a, b) => a[1].length - b[1].length);
        const [smallName, smallItems] = entries[0];
        const [nextName, nextItems] = entries[1];
        result[nextName] = [...nextItems, ...smallItems];
        delete result[smallName];
    }

    return result;
}

/**
 * Generate a Jeopardy-style clue from a question/answer pair.
 */
async function generateClue(model, question, answer, value) {
    const prompt = `You are a Jeopardy host. Convert this Q&A into a Jeopardy clue worth $${value}.

Original question: ${question}
Answer: ${answer}

Rules:
- Write in Jeopardy format: the clue should lead to the answer, NOT ask a question
- Keep it concise (1-2 sentences max)
- The $${value} value should reflect the difficulty (higher = harder/more specific clue)
- Return ONLY the clue text, nothing else

Clue:`;

    return await ollamaGenerate(model, prompt);
}

/**
 * Generate a Final Jeopardy question from a category theme.
 */
async function generateFinalJeopardy(model, categoryName, questions) {
    const examples = questions.slice(0, 3).map(q => `- ${q.answer}`).join('\n');
    const prompt = `You are a Jeopardy host writing the Final Jeopardy round.

Category: ${categoryName}
Some answers from this category:
${examples}

Write a challenging Final Jeopardy clue that fits this category. It should be harder than normal clues.
Return ONLY the clue text, and on the next line write "ANSWER: " followed by the answer.`;

    const raw = await ollamaGenerate(model, prompt);
    const lines = raw.split('\n').filter(l => l.trim());
    const answerLine = lines.find(l => l.toUpperCase().startsWith('ANSWER:'));
    const clue = lines[0];
    const answer = answerLine ? answerLine.replace(/^answer:\s*/i, '') : 'See host';
    return { clue, answer };
}

/**
 * Full board generation pipeline:
 * 1. Group questions into 5 categories
 * 2. Rank difficulty within each category
 * 3. Generate clues at correct point values
 * Returns structured board data ready to save to DB.
 */
async function generateBoard(model, questions, onProgress) {
    const total = questions.length;
    let done = 0;

    const report = (msg) => {
        if (onProgress) onProgress(msg, done, total);
    };

    report('Grouping questions into categories...');
    const grouped = await groupIntoCategories(model, questions);

    // ── Enforce exactly 5 questions per category (5×5 grid) ──
    const QUESTIONS_PER_CAT = 5;
    const catNames = Object.keys(grouped);

    // Build a pool of "spare" questions from categories that have > 5
    const sparePool = [];
    for (const name of catNames) {
        if (grouped[name].length > QUESTIONS_PER_CAT) {
            sparePool.push(...grouped[name].splice(QUESTIONS_PER_CAT));
        }
    }
    // Pad any category that has fewer than 5 questions
    for (const name of catNames) {
        while (grouped[name].length < QUESTIONS_PER_CAT && sparePool.length > 0) {
            grouped[name].push(sparePool.shift());
        }
        // Last resort: duplicate the last question if pool is exhausted
        while (grouped[name].length < QUESTIONS_PER_CAT && grouped[name].length > 0) {
            grouped[name].push({ ...grouped[name][grouped[name].length - 1] });
        }
    }

    const categories = [];

    for (let ci = 0; ci < catNames.length; ci++) {
        const catName = catNames[ci];
        const catQuestions = grouped[catName];

        report(`Ranking difficulty for: ${catName}`);
        const rankings = await rankDifficulty(model, catQuestions);
        rankings.sort((a, b) => a.difficulty - b.difficulty);

        const pointValues = [200, 400, 600, 800, 1000];
        // Always take exactly 5 (we padded above)
        const selected = rankings.slice(0, QUESTIONS_PER_CAT);

        const clues = [];
        for (let qi = 0; qi < selected.length; qi++) {
            const { index } = selected[qi];
            const q = catQuestions[index];
            const value = pointValues[qi];

            report(`Generating clue (${catName} $${value})...`);
            const clue = await generateClue(model, q.question, q.answer, value);
            done++;
            clues.push({ value, clue, answer: q.answer, originalQuestion: q.question });
        }

        categories.push({ name: catName, clues });
    }

    // Pick a single random Daily Double
    const allClueRefs = [];
    for (let ci = 0; ci < categories.length; ci++) {
        for (let qi = 0; qi < categories[ci].clues.length; qi++) {
            if (categories[ci].clues[qi].value >= 400) { // Daily Double only on 400+
                allClueRefs.push({ ci, qi });
            }
        }
    }
    if (allClueRefs.length > 0) {
        const dd = allClueRefs[Math.floor(Math.random() * allClueRefs.length)];
        categories[dd.ci].clues[dd.qi].isDailyDouble = true;
    }

    return categories;
}

/**
 * Judge whether a player's answer is correct.
 * Returns { correct: boolean, feedback: string }
 */
async function judgeAnswer(model, clue, correctAnswer, playerAnswer) {
    const prompt = `You are a Jeopardy judge. Decide if the player's answer is correct.

Clue: ${clue}
Correct Answer: ${correctAnswer}
Player's Answer: ${playerAnswer}

Rules:
- Accept minor spelling errors and abbreviations
- Accept partial answers if they clearly identify the correct answer
- Do NOT require "What is..." phrasing
- Return ONLY valid JSON, no other text:
{"correct": true, "feedback": "Correct! The answer is ${correctAnswer}."}
or
{"correct": false, "feedback": "Sorry, the correct answer is ${correctAnswer}."}`;

    try {
        const raw = await ollamaGenerate(model, prompt);
        const match = raw.match(/\{[\s\S]*\}/);
        if (!match) throw new Error('No JSON found');
        return JSON.parse(match[0]);
    } catch (e) {
        console.error('judgeAnswer failed:', e.message);
        // Fallback: simple string comparison
        const norm = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');
        const correct = norm(playerAnswer).includes(norm(correctAnswer)) ||
            norm(correctAnswer).includes(norm(playerAnswer));
        return {
            correct,
            feedback: correct
                ? `Correct! The answer is ${correctAnswer}.`
                : `Sorry, the correct answer is ${correctAnswer}.`
        };
    }
}

module.exports = { listModels, generateBoard, generateClue, generateFinalJeopardy, judgeAnswer };
