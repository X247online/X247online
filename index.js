require("dotenv").config()
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion
} = require("@whiskeysockets/baileys")
const axios = require("axios")
const pino = require("pino")
const qrcode = require("qrcode-terminal")
const { GoogleGenerativeAI } = require("@google/generative-ai")
const cheerio = require("cheerio")
const http = require("http")
const fs = require("fs")
const path = require("path")

// ─── Keep-Alive HTTP Server (required by Render, Railway, Heroku etc.) ────────
const PORT = process.env.PORT || 3000
const server = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "application/json" })
  res.end(JSON.stringify({ status: "ok", bot: "IQhub.Ai", uptime: process.uptime() }))
})
server.listen(PORT, () => console.log(`🌐 HTTP server running on port ${PORT}`))

// ─── Auth Persistence for Ephemeral Filesystems ───────────────────────────────
// Some platforms (Render free tier, Railway) wipe the disk on restart.
// If AUTH_CREDS_BASE64 env var is set, we restore auth from it on startup
// and save back to it after each update.
const AUTH_DIR = process.env.AUTH_DIR || "auth_info"

function ensureAuthDir() {
  if (!fs.existsSync(AUTH_DIR)) fs.mkdirSync(AUTH_DIR, { recursive: true })
}

function restoreAuthFromEnv() {
  const b64 = process.env.AUTH_CREDS_BASE64
  if (!b64) return
  try {
    ensureAuthDir()
    const json = Buffer.from(b64, "base64").toString("utf8")
    const filePath = path.join(AUTH_DIR, "creds.json")
    if (!fs.existsSync(filePath)) {
      fs.writeFileSync(filePath, json)
      console.log("✅ Auth credentials restored from environment variable.")
    }
  } catch (e) {
    console.warn("⚠️ Could not restore auth from AUTH_CREDS_BASE64:", e.message)
  }
}

// --------- Gemini AI Setup ---------

// Paste your API key from Google AI Studio between the quotes below
const GEMINI_KEY = "AIzaSyDtfxEqb-t-_MJGPN91IKvH3UhUh6xGMtw";

if (!GEMINI_KEY || GEMINI_KEY === "YOUR_ACTUAL_API_KEY_HERE") {
    console.error("❌ GEMINI_KEY is not set! Please insert your actual API key.");
    process.exit(1);
}

const genAI = new GoogleGenerativeAI(GEMINI_KEY);
const model = genAI.getGenerativeModel({ model: "gemini-1.5-flash" });

async function askAI(prompt) {
    try {
        if (!prompt) return "No prompt provided.";
        
        const result = await model.generateContent(prompt);
        const response = await result.response;
        return response.text();
        
    } catch (err) {
        console.error("AI Error:", err.message);
        return "Sorry, I'm having trouble thinking right now. Please try again later.";
    }
}

// --------- Subject Emojis ---------

const SUBJECT_EMOJIS = {
  "mathematics": "📐",
  "computer science": "💻",
  "combined science": "🔬",
  "physics": "⚛️",
  "chemistry": "⚗️",
  "mechanics": "⚙️",
  "biology": "🧬",
  "principles of accounts": "💰",
  "crop science": "🌱",
  "software engineering": "👨‍💻",
  "statistics": "📊",
  "geography": "🌍",
  "french": "🇫🇷",
  "shona": "📚",
  "history": "📜",
  "english": "📖",
  "literature in shona": "📕",
  "ndebele": "🗣️",
  "heritage studies": "🏛️",
  "literature in english": "📚",
  "family and religious studies": "⛪",
  "economics": "📈",
  "agriculture": "🌾",
  "commerce": "🏪",
  "business studies": "💼"
}

// ─── Session Management ───────────────────────────────────────────────────────
const userState = {}
const SESSION_TIMEOUT_MS = 10 * 60 * 1000 // 10 minutes

function resetSession(jid) {
  if (userState[jid]?.timeout) clearTimeout(userState[jid].timeout)
  delete userState[jid]
}

function touchSession(jid) {
  if (userState[jid]) {
    if (userState[jid].timeout) clearTimeout(userState[jid].timeout)
    userState[jid].timeout = setTimeout(() => {
      console.log(`🕐 Session expired for ${jid}`)
      delete userState[jid]
    }, SESSION_TIMEOUT_MS)
  }
}

// ─── Bot Core ─────────────────────────────────────────────────────────────────
let retryCount = 0
const MAX_RETRIES = 10

async function startBot() {
  restoreAuthFromEnv()
  ensureAuthDir()

  const { state: authState, saveCreds } = await useMultiFileAuthState(AUTH_DIR)
  const { version } = await fetchLatestBaileysVersion()

  const sock = makeWASocket({
    version,
    auth: authState,
    logger: pino({ level: "silent" }),
    browser: ["IQhub.Ai", "Chrome", "1.0.0"],
    defaultQueryTimeoutMs: 60000,
    connectTimeoutMs: 60000,
    keepAliveIntervalMs: 30000,
    retryRequestDelayMs: 2000
  })

  sock.ev.on("creds.update", saveCreds)

  sock.ev.on("connection.update", async (update) => {
    const { connection, lastDisconnect, qr } = update

    if (qr) {
      try {
        qrcode.generate(qr, { small: true })
        console.log("\n" + "=".repeat(60))
        console.log("✅ QR CODE GENERATED — Scan with WhatsApp!")
        console.log("📱 WhatsApp → Linked Devices → Link a Device")
        console.log("=".repeat(60) + "\n")
        console.log("💡 If QR is unreadable, visit: https://qr-code-generator.com")
        console.log("   and paste this text:\n", qr, "\n")
      } catch (err) {
        console.log("\n📋 QR TEXT (paste at https://qr-code-generator.com):\n", qr, "\n")
      }
    }

    if (connection === "open") {
      retryCount = 0
      console.log("\n🎉 CONNECTED TO WHATSAPP! Bot is running...\n")
    }

    if (connection === "close") {
      const statusCode = lastDisconnect?.error?.output?.statusCode
      const reason = lastDisconnect?.error?.message || "Unknown"
      console.log(`\n❌ Disconnected — Code: ${statusCode} | Reason: ${reason}`)

      if (statusCode === DisconnectReason.loggedOut) {
        console.log("⚠️  Logged out. Delete the auth_info folder and restart.")
        process.exit(1)
      }

      if (statusCode === 401) {
        console.log("⚠️  Unauthorized. Delete auth_info folder and restart.")
        process.exit(1)
      }

      if (retryCount >= MAX_RETRIES) {
        console.error(`❌ Failed to reconnect after ${MAX_RETRIES} attempts. Exiting.`)
        process.exit(1)
      }

      const delay = Math.min(5000 * Math.pow(1.5, retryCount), 60000)
      retryCount++
      console.log(`🔄 Reconnecting in ${Math.round(delay / 1000)}s (attempt ${retryCount}/${MAX_RETRIES})...`)
      setTimeout(startBot, delay)
    }
  })

  sock.ev.on("messages.upsert", async ({ messages }) => {
    try {
      const msg = messages[0]
      if (!msg.message || msg.key.fromMe) return

      const jid = msg.key.remoteJid

      // Private chats only — ignore groups
      if (jid.endsWith("@g.us")) return

      const text =
        msg.message.conversation?.trim() ||
        msg.message.extendedTextMessage?.text?.trim()

      if (!text) return

      console.log(`📩 [${new Date().toISOString()}] From ${jid}: ${text}`)

      const cmd = text.toLowerCase()

      // Reset on menu commands
      if (cmd === "menu" || cmd === "start" || cmd === "back") {
        resetSession(jid)
      }

      // New session
      if (!userState[jid]) {
        userState[jid] = { step: "level" }
        touchSession(jid)
        await sock.sendMessage(jid, {
          text:
            "👋 Welcome! I am *IQhub.Ai*, your education resource provider — developed with purpose to support your learning journey through smart, reliable, and interactive assistance.\n\n" +
            "Please select your level:\n1️⃣ Ordinary Level\n2️⃣ Advanced Level\n\n" +
            "💡 Type *menu* or *back* at any time to start over."
        })
        return
      }

      const userSession = userState[jid]
      touchSession(jid)

      // Step 1: Level selection
      if (userSession.step === "level") {
        if (text !== "1" && text !== "2") {
          await sock.sendMessage(jid, {
            text: "❌ Please enter *1* for Ordinary Level or *2* for Advanced Level."
          })
          return
        }
        userSession.level = text === "1" ? "ordinary" : "advanced"
        userSession.step = "subject"
        userSession.subjects = Object.keys(SUBJECT_EMOJIS)

        let menu = `📚 Select a subject for *${userSession.level.toUpperCase()} LEVEL*:\n\n`
        userSession.subjects.forEach((subject, i) => {
          const emoji = SUBJECT_EMOJIS[subject]
          menu += `${i + 1}. ${emoji} ${subject.charAt(0).toUpperCase() + subject.slice(1)}\n`
        })
        menu +=
          "\n💬 Reply with the subject number.\n\n" +
          "💡 *OR* just ask me any educational question — I'm your AI assistant!"
        await sock.sendMessage(jid, { text: menu })
        return
      }

      // AI fallback: non-numeric input when expecting a number
      const isNumber = /^\d+$/.test(text.trim())
      const isMenuCmd = ["menu", "start", "back"].includes(cmd)
      let shouldTriggerAI = false
      if (!isMenuCmd && !isNumber) {
        if (["subject", "resource_type", "file"].includes(userSession.step)) {
          shouldTriggerAI = true
        }
      }

      if (shouldTriggerAI) {
        await sock.sendMessage(jid, { text: "🤖 Thinking..." })
        const aiResponse = await askAI(text)
        await sock.sendMessage(jid, {
          text: `🎓 *AI Assistant*:\n\n${aiResponse}\n\n_Tip: Type *menu* to return to file downloads._`
        })
        return
      }

      // Step 2: Subject selection
      if (userSession.step === "subject") {
        const index = parseInt(text) - 1
        if (isNaN(index) || index < 0 || index >= userSession.subjects.length) {
          await sock.sendMessage(jid, { text: "❌ Invalid choice. Please enter a number from the list." })
          return
        }
        userSession.subject = userSession.subjects[index]
        userSession.step = "resource_type"
        await sock.sendMessage(jid, {
          text: `Select resource type for ${SUBJECT_EMOJIS[userSession.subject]} *${userSession.subject}*:\n\n1️⃣ 📘 Books\n2️⃣ 📄 Question Papers`
        })
        return
      }

      // Step 3: Resource type
      if (userSession.step === "resource_type") {
        if (text !== "1" && text !== "2") {
          await sock.sendMessage(jid, { text: "❌ Please enter *1* for Books or *2* for Question Papers." })
          return
        }
        userSession.resource = text === "1" ? "books" : "papers"
        userSession.step = "file"
        await sock.sendMessage(jid, { text: "⏳ Fetching resources, please wait..." })

        try {
          const apiUrl = `https://hahkesa-swiftlab.onrender.com/${userSession.resource}/${userSession.level}/${userSession.subject}`
          const res = await axios.get(apiUrl, { timeout: 15000 })

          let files = []

          if (typeof res.data === "string" && res.data.includes("<!DOCTYPE html>")) {
            const $ = cheerio.load(res.data)
            $(".book-item").each((i, el) => {
              const title = $(el).find(".book-title").text().trim()
              const downloadUrl = $(el).find(".action-btn.read").attr("href")
              const idMatch = downloadUrl ? downloadUrl.match(/\/view_pdf\/(\d+)/) : null
              const id = idMatch ? idMatch[1] : null
              if (title && id) {
                files.push({ TITLE: title, BOOK_ID: id, PAPER_ID: id, FILENAME: title })
              }
            })
          } else {
            files = res.data.books || res.data.papers || res.data.files || []
          }

          if (files.length === 0) {
            await sock.sendMessage(jid, { text: "❌ No resources found for this subject.\n\n💬 Type *menu* to start over." })
            resetSession(jid)
            return
          }

          userSession.files = files

          let menu = `📚 Available ${userSession.resource} for ${SUBJECT_EMOJIS[userSession.subject]} *${userSession.subject}*:\n\n`
          files.forEach((f, i) => {
            const title = f.TITLE || "Untitled"
            const year = f.BOOK_YEAR ? ` (${f.BOOK_YEAR})` : ""
            const size = f.FILE_SIZE ? ` · ${f.FILE_SIZE} MB` : ""
            menu += `${i + 1}. ${title}${year}${size}\n`
          })
          menu += "\n💬 Reply with the number to download."
          await sock.sendMessage(jid, { text: menu })
        } catch (err) {
          console.error("API Error:", err.message)
          await sock.sendMessage(jid, {
            text: "⚠️ Could not fetch resources. Please try again later.\n\n💬 Type *menu* to start over."
          })
          resetSession(jid)
        }
        return
      }

      // Step 4: File download
      if (userSession.step === "file") {
        const index = parseInt(text) - 1
        if (isNaN(index) || index < 0 || index >= userSession.files.length) {
          await sock.sendMessage(jid, { text: "❌ Invalid choice. Please enter a valid number from the list." })
          return
        }

        const file = userSession.files[index]
        await sock.sendMessage(jid, { text: "📤 Preparing your file, please wait..." })

        try {
          const fileId = file.BOOK_ID || file.PAPER_ID
          const fileName = file.FILENAME || file.TITLE || "document"

          await sock.sendMessage(jid, {
            document: { url: `https://hahkesa-swiftlab.onrender.com/view_pdf/${fileId}` },
            mimetype: "application/pdf",
            fileName: fileName.endsWith(".pdf") ? fileName : `${fileName}.pdf`
          })

          await sock.sendMessage(jid, {
            text: "✅ File sent successfully!\n\n💬 Type *menu* to get another resource."
          })
        } catch (err) {
          console.error("Send Error:", err.message)
          await sock.sendMessage(jid, {
            text: "❌ Failed to send the file. Please try again later.\n\n💬 Type *menu* to start over."
          })
        }

        resetSession(jid)
      }
    } catch (error) {
      console.error("Unhandled message error:", error)
    }
  })
}

// ─── Graceful Shutdown ────────────────────────────────────────────────────────
process.on("SIGTERM", () => {
  console.log("🛑 SIGTERM received. Shutting down gracefully...")
  server.close()
  process.exit(0)
})

process.on("SIGINT", () => {
  console.log("\n🛑 SIGINT received. Shutting down gracefully...")
  server.close()
  process.exit(0)
})

process.on("uncaughtException", (err) => {
  console.error("💥 Uncaught Exception:", err)
})

process.on("unhandledRejection", (reason) => {
  console.error("💥 Unhandled Rejection:", reason)
})

// ─── Start ────────────────────────────────────────────────────────────────────
startBot().catch((err) => {
  console.error("Fatal startup error:", err)
  process.exit(1)
})

