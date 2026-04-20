import { LANGS } from "./config.js";

const $ = (id) => document.getElementById(id);

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function timeFormat(ts) {
  const d = new Date(ts);
  return d.toLocaleTimeString("pl-PL", { hour: "2-digit", minute: "2-digit" });
}

export class ChatUI {
  constructor({ myLang, myRole, onSendText, onSendVoice, onPlayTTS, onRequestAudioUrl }) {
    this.myLang = myLang;
    this.myRole = myRole; // "owner" | "contact"
    this.onSendText = onSendText;
    this.onSendVoice = onSendVoice;
    this.onPlayTTS = onPlayTTS;
    this.onRequestAudioUrl = onRequestAudioUrl; // for contact, fetch signed URL for audio
    this.messages = [];
    this.recorder = null;
    this.chunks = [];
    this.recording = false;
    this._attachComposer();
  }

  setStatus(msg, type = "") {
    const el = $("status");
    if (!el) return;
    el.textContent = msg;
    el.className = "status" + (type ? " " + type : "");
    if (type === "success") setTimeout(() => { if (el.textContent === msg) el.textContent = ""; }, 1500);
  }

  setMessages(msgs) {
    this.messages = msgs;
    this.render();
    this.scrollToBottom();
  }

  addMessage(msg) {
    if (this.messages.some((m) => m.id === msg.id)) return;
    this.messages.push(msg);
    this.messages.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
    this.render();
    this.scrollToBottom();
  }

  render() {
    const container = $("messages");
    if (!container) return;
    container.innerHTML = this.messages.map((m) => this.renderMessage(m)).join("");
    this.messages.forEach((m) => this.attachMessageHandlers(m));
  }

  renderMessage(m) {
    const isMine = m.sender === this.myRole;
    const mainText = m.translations?.[this.myLang] || m.original_text;
    const showOriginal = m.original_lang !== this.myLang;
    const voiceRow = m.message_type === "voice"
      ? `<div class="voice-row">
           <button class="play-btn play-original" data-id="${m.id}" data-path="${m.audio_path || ""}" title="Odtwórz oryginał" ${m.audio_path ? "" : "disabled"}>▶</button>
           <span style="font-size:11px;opacity:0.7">${m.audio_path ? "Oryginał (72h)" : "Oryginał wygasł"}</span>
         </div>`
      : "";
    return `
      <div class="msg ${isMine ? "mine" : "theirs"}" data-id="${m.id}">
        <div class="main-text">${escapeHtml(mainText)}</div>
        ${voiceRow}
        <div class="meta">
          <span>${timeFormat(m.created_at)}</span>
          <button class="play-btn play-tts" data-id="${m.id}" title="Odtwórz">🔊</button>
          ${showOriginal ? `<button class="orig-toggle" data-id="${m.id}">pokaż oryginał</button>` : ""}
        </div>
        <div class="original-text hidden" data-for="${m.id}">${escapeHtml(m.original_text)}</div>
      </div>`;
  }

  attachMessageHandlers(m) {
    const ttsBtn = document.querySelector(`.play-tts[data-id="${m.id}"]`);
    if (ttsBtn) ttsBtn.onclick = () => {
      const text = m.translations?.[this.myLang] || m.original_text;
      this.onPlayTTS?.(text);
    };
    const origBtn = document.querySelector(`.orig-toggle[data-id="${m.id}"]`);
    if (origBtn) origBtn.onclick = () => {
      const origEl = document.querySelector(`.original-text[data-for="${m.id}"]`);
      if (origEl) origEl.classList.toggle("hidden");
      origBtn.textContent = origEl.classList.contains("hidden") ? "pokaż oryginał" : "ukryj oryginał";
    };
    const origPlay = document.querySelector(`.play-original[data-id="${m.id}"]`);
    if (origPlay && m.audio_path) origPlay.onclick = async () => {
      const url = await this.onRequestAudioUrl?.(m);
      if (url) {
        const audio = new Audio(url);
        audio.play().catch(() => {});
      }
    };
  }

  scrollToBottom() {
    const container = $("messages");
    if (container) container.scrollTop = container.scrollHeight;
  }

  _attachComposer() {
    const composer = $("composer");
    const sendBtn = $("send-btn");
    const micBtn = $("mic-btn");
    if (!composer || !sendBtn || !micBtn) return;

    composer.addEventListener("input", () => {
      composer.style.height = "auto";
      composer.style.height = Math.min(composer.scrollHeight, 120) + "px";
    });

    const doSend = async () => {
      const text = composer.value.trim();
      if (!text) return;
      sendBtn.disabled = true;
      try {
        await this.onSendText(text);
        composer.value = "";
        composer.style.height = "auto";
      } catch (e) {
        this.setStatus("Błąd: " + e.message, "error");
      } finally {
        sendBtn.disabled = false;
      }
    };

    sendBtn.onclick = doSend;
    composer.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !this._isMobile()) {
        e.preventDefault();
        doSend();
      }
    });

    const startRec = async (e) => {
      e.preventDefault();
      if (this.recording) return;
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const mimeType = MediaRecorder.isTypeSupported("audio/mp4") ? "audio/mp4" : "audio/webm";
        this.recorder = new MediaRecorder(stream, { mimeType });
        this.chunks = [];
        this.recorder.ondataavailable = (ev) => { if (ev.data.size > 0) this.chunks.push(ev.data); };
        this.recorder.onstop = async () => {
          stream.getTracks().forEach((t) => t.stop());
          const blob = new Blob(this.chunks, { type: mimeType });
          this.setStatus("Wysyłanie głosówki...");
          try {
            await this.onSendVoice(blob, mimeType);
            this.setStatus("Wysłano", "success");
          } catch (err) {
            this.setStatus("Błąd: " + err.message, "error");
          }
        };
        this.recorder.start();
        this.recording = true;
        micBtn.classList.add("recording");
        this.setStatus("Nagrywam... puść aby wysłać");
      } catch (err) {
        this.setStatus("Brak dostępu do mikrofonu: " + err.message, "error");
      }
    };

    const stopRec = (e) => {
      e.preventDefault();
      if (!this.recording) return;
      this.recorder.stop();
      this.recording = false;
      micBtn.classList.remove("recording");
    };

    micBtn.addEventListener("touchstart", startRec, { passive: false });
    micBtn.addEventListener("touchend", stopRec);
    micBtn.addEventListener("touchcancel", stopRec);
    micBtn.addEventListener("mousedown", startRec);
    micBtn.addEventListener("mouseup", stopRec);
    micBtn.addEventListener("mouseleave", stopRec);
  }

  _isMobile() {
    return /iPhone|iPad|Android/i.test(navigator.userAgent);
  }
}

export function setHeader(contactName, contactLang) {
  const nameEl = $("contact-name");
  const langEl = $("contact-lang");
  if (nameEl) nameEl.textContent = contactName;
  if (langEl) langEl.textContent = `Pisze po: ${LANGS[contactLang].flag} ${LANGS[contactLang].name}`;
}
