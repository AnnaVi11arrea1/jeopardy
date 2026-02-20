const low = require('lowdb');
const FileSync = require('lowdb/adapters/FileSync');
const path = require('path');
const { v4: uuidv4 } = require('uuid');

const adapter = new FileSync(path.join(__dirname, 'db.json'));
const db = low(adapter);

// Default structure
db.defaults({
  games: [],
  categories: [],
  questions: [],
  sessions: []
}).write();

// ── Games ──
function createGame(name, description = '') {
  const id = uuidv4();
  db.get('games').push({ id, name, description, created_at: new Date().toISOString() }).write();
  return id;
}

function listGames() {
  return db.get('games').value().slice().reverse();
}

function getGame(id) {
  const game = db.get('games').find({ id }).value();
  if (!game) return null;
  const categories = db.get('categories').filter({ game_id: id }).sortBy('position').value();
  for (const cat of categories) {
    cat.questions = db.get('questions').filter({ category_id: cat.id }).sortBy('value').value();
  }
  game.categories = categories;
  return game;
}

function deleteGame(id) {
  const categories = db.get('categories').filter({ game_id: id }).value();
  for (const cat of categories) {
    db.get('questions').remove({ category_id: cat.id }).write();
  }
  db.get('categories').remove({ game_id: id }).write();
  db.get('games').remove({ id }).write();
}

// ── Categories ──
function createCategory(gameId, name, position) {
  const id = uuidv4();
  db.get('categories').push({ id, game_id: gameId, name, position }).write();
  return id;
}

// ── Questions ──
function createQuestion(categoryId, value, clue, answer, originalQuestion, isDailyDouble = false) {
  const id = uuidv4();
  db.get('questions').push({
    id, category_id: categoryId, value, clue, answer,
    original_question: originalQuestion,
    is_daily_double: isDailyDouble ? 1 : 0
  }).write();
  return id;
}

function updateQuestion(id, clue) {
  db.get('questions').find({ id }).assign({ clue }).write();
}

function getQuestion(id) {
  return db.get('questions').find({ id }).value();
}

// ── Sessions ──
function createSession(gameId, teams) {
  const id = uuidv4();
  const game = getGame(gameId);

  const boardState = {};
  for (const cat of game.categories) {
    for (const q of cat.questions) {
      boardState[q.id] = { answered: false, answeredBy: null };
    }
  }

  db.get('sessions').push({
    id, game_id: gameId,
    teams,
    board_state: boardState,
    current_clue_id: null,
    phase: 'board',
    final_question: null,
    final_answer: null,
    created_at: new Date().toISOString()
  }).write();
  return id;
}

function getSession(id) {
  return db.get('sessions').find({ id }).value();
}

function updateSession(id, updates) {
  db.get('sessions').find({ id }).assign(updates).write();
}

function listSessions() {
  return db.get('sessions').value().slice().reverse();
}

module.exports = {
  createGame, listGames, getGame, deleteGame,
  createCategory, createQuestion, updateQuestion, getQuestion,
  createSession, getSession, updateSession, listSessions
};
