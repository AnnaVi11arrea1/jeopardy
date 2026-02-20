const fetch = require('node-fetch');

/**
 * Parse a public Google Sheets URL and fetch its content as CSV.
 * Supports both /edit and /pub URLs.
 */
function extractSheetId(url) {
    const match = url.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
    if (!match) throw new Error('Invalid Google Sheets URL');
    return match[1];
}

async function fetchSheetCsv(sheetUrl) {
    const sheetId = extractSheetId(sheetUrl);
    const csvUrl = `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv`;

    const res = await fetch(csvUrl);
    if (!res.ok) {
        throw new Error(`Failed to fetch sheet (${res.status}). Make sure the sheet is shared as "Anyone with the link can view".`);
    }
    return res.text();
}

/**
 * Parse CSV text into rows of [question, answer].
 * Skips header row and empty rows.
 * Column A = question, Column B = answer.
 */
function parseCsv(csvText) {
    const lines = csvText.split('\n');
    const results = [];

    for (let i = 1; i < lines.length; i++) { // skip header
        const line = lines[i].trim();
        if (!line) continue;

        // Handle quoted CSV fields
        const cols = parseCSVLine(line);
        const question = cols[0] ? cols[0].trim() : '';
        const answer = cols[1] ? cols[1].trim() : '';

        if (question && answer) {
            results.push({ question, answer });
        }
    }
    return results;
}

function parseCSVLine(line) {
    const results = [];
    let current = '';
    let inQuotes = false;

    for (let i = 0; i < line.length; i++) {
        const char = line[i];
        if (char === '"') {
            if (inQuotes && line[i + 1] === '"') {
                current += '"';
                i++;
            } else {
                inQuotes = !inQuotes;
            }
        } else if (char === ',' && !inQuotes) {
            results.push(current);
            current = '';
        } else {
            current += char;
        }
    }
    results.push(current);
    return results;
}

/**
 * Full import pipeline: fetch CSV → parse → return Q&A pairs
 */
async function importFromSheet(sheetUrl) {
    const csv = await fetchSheetCsv(sheetUrl);
    const questions = parseCsv(csv);
    if (questions.length === 0) {
        throw new Error('No questions found. Make sure Column A has questions and Column B has answers.');
    }
    return questions;
}

module.exports = { importFromSheet };
