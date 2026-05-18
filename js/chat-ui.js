import { LANGS } from "./config.js";
import { compressImage } from "./image-compress.js";

const $ = (id) => document.getElementById(id);

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function timeFormat(ts) {
  const d = new Date(ts);
  return d.toLocaleTimeString("pl-PL", { hour: "2-digit", minute: "2-digit" });
}

export class ChatUI {
  constructor({ myLang, myRole, onSendText, onSendVoice, onSendImage, onTranslateImage, onPlayTTS, onRequestAudioUrl, onRequestFileUrl }) {
    this.myLang = myLang;
    this.myRole = myRole; // "owner" | "contact"
    this.onSendText = onSendText;
    this.onSendVoice = onSendVoice;
    this.onSendImage = onSendImage;
    this.onTranslateImage = onTranslateImage;
    this.onPlayTTS = onPlayTTS;
    this.onRequestAudioUrl = onRequestAudioUrl;
    this.onRequestFileUrl = onRequestFileUrl;
    this.messages = [];
    this.pendingMessages = new Map(); // tempId -> optimistic msg
    this.fileUrlCache = new Map(); // file_path -> { url, ts }
    this.recorder = null;
    this.chunks = [];
    this.recording = false;
    this._attachComposer();
    this._attachLightbox();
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
    // If this message matches a pending optimistic one (same sender, similar text, recent), remove the pending
    const matchingPending = [...this.pendingMessages.entries()].find(([, p]) =>
      p.sender === msg.sender &&
      p.original_text === msg.original_text &&
      Math.abs(new Date(p.created_at) - new Date(msg.created_at)) < 30_000,
    );
    if (matchingPending) {
      const [tempId] = matchingPending;
      this.pendingMessages.delete(tempId);
      const el = document.querySelector(`[data-id="${tempId}"]`);
      if (el) el.remove();
    }
    this.messages.push(msg);
    this.messages.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
    this._appendMessage(msg);
    this.scrollToBottom();
  }

  addOptimisticMessage(text, messageType = "text", previewUrl = null) {
    const tempId = `temp-${crypto.randomUUID()}`;
    const msg = {
      id: tempId,
      sender: this.myRole,
      message_type: messageType,
      original_lang: this.myLang,
      original_text: text,
      translations: messageType === "image" ? {} : { [this.myLang]: text },
      audio_path: null,
      file_path: null,
      created_at: new Date().toISOString(),
      _pending: true,
      _previewUrl: previewUrl,
    };
    this.pendingMessages.set(tempId, msg);
    this._appendMessage(msg);
    this.scrollToBottom();
    return tempId;
  }

  markPendingFailed(tempId, errorMsg) {
    const msg = this.pendingMessages.get(tempId);
    if (!msg) return;
    msg._failed = true;
    msg._error = errorMsg;
    const el = document.querySelector(`[data-id="${tempId}"]`);
    if (el) {
      el.outerHTML = this.renderMessage(msg);
      this.attachMessageHandlers(msg);
    }
  }

  removePending(tempId) {
    this.pendingMessages.delete(tempId);
    const el = document.querySelector(`[data-id="${tempId}"]`);
    if (el) el.remove();
  }

  _appendMessage(msg) {
    const container = $("messages");
    if (!container) return;
    const wrapper = document.createElement("div");
    wrapper.innerHTML = this.renderMessage(msg);
    const node = wrapper.firstElementChild;
    if (node) {
      container.appendChild(node);
      this.attachMessageHandlers(msg);
    }
  }

  render() {
    const container = $("messages");
    if (!container) return;
    const allMsgs = [...this.messages, ...this.pendingMessages.values()].sort(
      (a, b) => new Date(a.created_at) - new Date(b.created_at),
    );
    container.innerHTML = allMsgs.map((m) => this.renderMessage(m)).join("");
    allMsgs.forEach((m) => this.attachMessageHandlers(m));
  }

  renderMessage(m) {
    const isMine = m.sender === this.myRole;
    const pendingClass = m._pending ? " pending" : "";
    const failedClass = m._failed ? " failed" : "";
    const stateIcon = m._failed
      ? `<span title="${escapeHtml(m._error || "Błąd")}" style="color:#ff453a">✕ błąd</span>`
      : m._pending
      ? `<span title="Wysyłam..." class="sending-indicator">⏱</span>`
      : `<span title="Wysłane">✓</span>`;

    // === IMAGE MESSAGE ===
    if (m.message_type === "image") {
      const imgSrc = m._previewUrl || "";
      const imgPending = m._pending
        ? `<div class="voice-row"><span style="font-size:12px;opacity:0.7">Wysylanie zdjecia...</span></div>`
        : "";

      // Check if already translated
      const hasTranslation = !m._pending && m.translations && Object.keys(m.translations).length > 0;
      const translatedText = hasTranslation ? (m.translations[this.myLang] || m.original_text) : "";

      // Show translation result OR translate button
      let ocrSection = "";
      if (hasTranslation) {
        const showOrig = m.original_text && m.original_text !== "[obraz]" && m.original_text !== translatedText;
        ocrSection = `
          <div class="ocr-text">${escapeHtml(translatedText)}</div>
          ${showOrig ? `<button class="orig-toggle" data-id="${m.id}">pokaz oryginal</button>` : ""}
          ${showOrig ? `<div class="original-text hidden" data-for="${m.id}">${escapeHtml(m.original_text)}</div>` : ""}`;
      } else if (!m._pending) {
        ocrSection = `<button class="translate-img-btn" data-id="${m.id}">Przetlumacz zdjecie</button>`;
      }

      return `
        <div class="msg ${isMine ? "mine" : "theirs"}${pendingClass}${failedClass}" data-id="${m.id}">
          <img class="chat-img" data-id="${m.id}" data-file-path="${escapeHtml(m.file_path || "")}" src="${imgSrc}" loading="lazy" alt="Zdjecie" />
          ${ocrSection}
          ${imgPending}
          <div class="meta">
            <span>${timeFormat(m.created_at)}</span>
            ${isMine ? stateIcon : ""}
          </div>
        </div>`;
    }

    // === TEXT / VOICE MESSAGE ===
    const mainText = m.translations?.[this.myLang] || m.original_text;
    const showOriginal = m.original_lang !== this.myLang && !m._pending;
    const voiceRow = m.message_type === "voice" && !m._pending
      ? `<div class="voice-row">
           <button class="play-btn play-original" data-id="${m.id}" data-path="${m.audio_path || ""}" title="Odtwórz oryginał" ${m.audio_path ? "" : "disabled"}>▶</button>
           <span style="font-size:11px;opacity:0.7">${m.audio_path ? "Oryginał (72h)" : "Oryginał wygasł"}</span>
         </div>`
      : "";
    const voicePending = m.message_type === "voice" && m._pending
      ? `<div class="voice-row"><span style="font-size:12px;opacity:0.7">transkrypcja i tlumaczenie...</span></div>`
      : "";

    return `
      <div class="msg ${isMine ? "mine" : "theirs"}${pendingClass}${failedClass}" data-id="${m.id}">
        <div class="main-text">${escapeHtml(mainText)}</div>
        ${voiceRow}
        ${voicePending}
        <div class="meta">
          <span>${timeFormat(m.created_at)}</span>
          ${isMine ? stateIcon : ""}
          ${!m._pending && !m._failed ? `<button class="play-btn play-tts" data-id="${m.id}" title="Odtwórz">🔊</button>` : ""}
          ${showOriginal ? `<button class="orig-toggle" data-id="${m.id}">pokaż oryginał</button>` : ""}
        </div>
        <div class="original-text hidden" data-for="${m.id}">${escapeHtml(m.original_text)}</div>
      </div>`;
  }

  attachMessageHandlers(m) {
    // Image: lazy-load signed URL + lightbox + translate button + orig toggle
    if (m.message_type === "image") {
      const imgEl = document.querySelector(`.chat-img[data-id="${m.id}"]`);
      if (imgEl && !m._pending && m.file_path) {
        this._resolveFileUrl(m.file_path).then((url) => {
          if (url) imgEl.src = url;
        });
        imgEl.onclick = () => {
          const src = imgEl.src;
          if (src) this._openLightbox(src);
        };
      }
      if (imgEl && m._previewUrl) {
        imgEl.onclick = () => this._openLightbox(m._previewUrl);
      }

      // "Przetlumacz zdjecie" button
      const translateBtn = document.querySelector(`.translate-img-btn[data-id="${m.id}"]`);
      if (translateBtn) {
        translateBtn.onclick = async () => {
          translateBtn.textContent = "Tlumacze...";
          translateBtn.disabled = true;
          try {
            const result = await this.onTranslateImage?.(m);
            if (result && result.detected) {
              // Update local message data and re-render this bubble
              m.original_text = result.original_text;
              m.translations = result.translations;
              const msgEl = document.querySelector(`.msg[data-id="${m.id}"]`);
              if (msgEl) {
                const wrapper = document.createElement("div");
                wrapper.innerHTML = this.renderMessage(m);
                msgEl.replaceWith(wrapper.firstElementChild);
                this.attachMessageHandlers(m);
              }
            } else {
              translateBtn.textContent = "Brak tekstu na zdjeciu";
              setTimeout(() => { translateBtn.textContent = "Przetlumacz zdjecie"; translateBtn.disabled = false; }, 3000);
            }
          } catch (e) {
            translateBtn.textContent = "Blad — sprobuj ponownie";
            translateBtn.disabled = false;
          }
        };
      }

      // Original text toggle for OCR
      const origBtn = document.querySelector(`.orig-toggle[data-id="${m.id}"]`);
      if (origBtn) origBtn.onclick = () => {
        const origEl = document.querySelector(`.original-text[data-for="${m.id}"]`);
        if (origEl) origEl.classList.toggle("hidden");
        origBtn.textContent = origEl.classList.contains("hidden") ? "pokaz oryginal" : "ukryj oryginal";
      };
      return;
    }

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

  async _resolveFileUrl(filePath) {
    const cached = this.fileUrlCache.get(filePath);
    if (cached && Date.now() - cached.ts < 50 * 60 * 1000) return cached.url;
    try {
      const url = await this.onRequestFileUrl?.({ file_path: filePath });
      if (url) this.fileUrlCache.set(filePath, { url, ts: Date.now() });
      return url;
    } catch {
      return null;
    }
  }

  _openLightbox(src) {
    const lb = $("lightbox");
    const img = $("lightbox-img");
    if (!lb || !img) return;
    img.src = src;
    lb.classList.remove("hidden");
  }

  _closeLightbox() {
    const lb = $("lightbox");
    if (lb) lb.classList.add("hidden");
  }

  _attachLightbox() {
    const lb = $("lightbox");
    const closeBtn = $("lightbox-close");
    if (closeBtn) closeBtn.onclick = () => this._closeLightbox();
    if (lb) lb.onclick = (e) => { if (e.target === lb) this._closeLightbox(); };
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
      composer.value = "";
      composer.style.height = "auto";
      const tempId = this.addOptimisticMessage(text, "text");
      try {
        await this.onSendText(text);
      } catch (e) {
        this.markPendingFailed(tempId, e.message);
        this.setStatus("Błąd: " + e.message, "error");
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
          const tempId = this.addOptimisticMessage("🎙️ Głosówka...", "voice");
          try {
            await this.onSendVoice(blob, mimeType);
          } catch (err) {
            this.markPendingFailed(tempId, err.message);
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

    // === Attach (image/file) ===
    const attachBtn = $("attach-btn");
    const fileInput = $("file-input");
    if (attachBtn && fileInput) {
      attachBtn.onclick = () => fileInput.click();
      fileInput.onchange = async () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        fileInput.value = ""; // reset for re-select

        try {
          const compressed = await compressImage(file);
          const previewUrl = URL.createObjectURL(compressed);
          const tempId = this.addOptimisticMessage(file.name || "[obraz]", "image", previewUrl);
          try {
            await this.onSendImage?.(compressed);
          } catch (e) {
            this.markPendingFailed(tempId, e.message);
            this.setStatus("Blad: " + e.message, "error");
          }
        } catch (e) {
          this.setStatus("Blad kompresji: " + e.message, "error");
        }
      };
    }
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
