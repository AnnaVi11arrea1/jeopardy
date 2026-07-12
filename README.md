<div align="center">

# 🎩 Jeopardy — with an AI Host

**A real-time multiplayer Jeopardy game hosted by a snarky Ollama AI.**

Spin up a game, invite players to buzz in from their own devices, and let a locally-run
AI play host — reading clues, judging answers, and keeping the banter going.

<img src="public/hostllama.png" width="180" alt="Llama AI host" />

[![Node.js](https://img.shields.io/badge/Node.js-Express-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Socket.io](https://img.shields.io/badge/Realtime-Socket.io-010101?logo=socketdotio&logoColor=white)](https://socket.io/)
[![Ollama](https://img.shields.io/badge/AI_Host-Ollama-000000?logo=ollama&logoColor=white)](https://ollama.com/)
[![License](https://img.shields.io/badge/License-MIT-green.svg)](#-license)

</div>

---

## ✨ Overview

This is a browser-based, **multiplayer** take on the classic quiz show. One machine runs the
game server; players join from their phones or laptops and buzz in live over WebSockets. An
**Ollama-powered AI host** reads the board, adjudicates answers, and adds some personality —
all running locally, no cloud required.

---

## 🎯 Features

- **🕹️ Real-time multiplayer** — players buzz in live via Socket.io
- **🤖 AI game host** — a locally-run Ollama model hosts, reads clues, and reacts
- **📊 Google Sheets question packs** — author your categories and clues in a spreadsheet
- **🛠️ Management view** — a dedicated `manage.html` screen to run the game
- **💾 Zero-config storage** — game state persisted with lightweight `lowdb` (JSON)
- **🌐 Self-hosted** — everything runs on your own machine/network

---

## 🧱 Tech Stack

| Part | Technology |
|------|------------|
| Server | Node.js, Express |
| Realtime | Socket.io |
| AI Host | Ollama (via `node-fetch`) |
| Storage | lowdb (JSON) |
| Questions | Google Sheets integration (`sheets.js`) |
| Config | dotenv |

---

## 🚀 Getting Started

### Prerequisites
- [Node.js](https://nodejs.org/)
- [Ollama](https://ollama.com/) running locally (for the AI host)

### Setup

```bash
# 1. Clone and install
git clone https://github.com/AnnaVi11arrea1/jeopardy.git
cd jeopardy
npm install

# 2. Create a .env file (see Configuration below)

# 3. Start the server
npm start        # or: npm run dev  (auto-reload with nodemon)
```

Then open the game in your browser:

| Screen | File | Purpose |
|--------|------|---------|
| Landing | `public/index.html` | Join / start a game |
| Game board | `public/game.html` | The live Jeopardy board |
| Manage | `public/manage.html` | Host/operator controls |

---

## ⚙️ Configuration

Create a `.env` file in the project root. Depending on your setup you'll want values for:

- **Ollama** endpoint/model (defaults to a local Ollama instance)
- **Google Sheets** credentials/sheet ID for your question packs

See `ollama.js` and `sheets.js` for the exact variables referenced.

---

## 📁 Project Structure

```
jeopardy/
├── server.js          # Express + Socket.io server entry point
├── ollama.js          # AI host integration
├── sheets.js          # Google Sheets question loader
├── db.js              # lowdb persistence
├── routes/games.js    # Game routes
└── public/            # Front-end (index, game, manage) + assets
```

---

## 📄 License

Released under the MIT License.

<div align="center">

Made with 🎉 by [Anna Villarreal](https://github.com/AnnaVi11arrea1)

</div>
