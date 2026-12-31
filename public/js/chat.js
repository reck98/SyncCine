/**
 * SyncCine — Chat & System Activity Log Module
 * Uses strictly createElement + textContent (zero innerHTML) to prevent XSS.
 */

function formatMessageTime(ts) {
  const d = new Date(Number.isFinite(ts) ? ts : Date.now());
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export class ChatManager {
  /**
   * @param {object} options
   * @param {HTMLElement} options.containerEl
   * @param {HTMLFormElement} options.formEl
   * @param {HTMLInputElement} options.inputEl
   * @param {HTMLElement | null} options.charHintEl
   * @param {(text: string) => void} options.onSend
   * @param {(count: number) => void} options.onUnreadChange
   * @param {() => boolean} options.isVisible
   */
  constructor({
    containerEl,
    formEl,
    inputEl,
    charHintEl,
    onSend,
    onUnreadChange,
    isVisible,
  }) {
    this.containerEl = containerEl;
    this.formEl = formEl;
    this.inputEl = inputEl;
    this.charHintEl = charHintEl;
    this.onSend = onSend;
    this.onUnreadChange = onUnreadChange;
    this.isVisible = isVisible;

    this.unreadCount = 0;
    this.selfSocketId = null;
    this.maxMessages = 250;

    this.#bindEvents();
  }

  setSelfSocketId(id) {
    this.selfSocketId = id;
  }

  #bindEvents() {
    this.formEl.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = this.inputEl.value.trim();
      if (!text) return;
      this.onSend(text.slice(0, 500));
      this.inputEl.value = '';
      this.#updateCharHint();
    });

    this.inputEl.addEventListener('input', () => {
      this.#updateCharHint();
    });
  }

  #updateCharHint() {
    if (!this.charHintEl) return;
    const len = this.inputEl.value.length;
    if (len >= 400) {
      this.charHintEl.textContent = `${len} / 500`;
      this.charHintEl.classList.remove('hidden');
    } else {
      this.charHintEl.classList.add('hidden');
    }
  }

  #isNearBottom() {
    const { scrollHeight, scrollTop, clientHeight } = this.containerEl;
    return scrollHeight - scrollTop - clientHeight < 80;
  }

  #scrollToBottom() {
    this.containerEl.scrollTop = this.containerEl.scrollHeight;
  }

  #trimOldMessages() {
    while (this.containerEl.children.length > this.maxMessages) {
      this.containerEl.removeChild(this.containerEl.firstChild);
    }
  }

  addChatMessage(msg) {
    const shouldStick = this.#isNearBottom();
    const isSelf = Boolean(this.selfSocketId && msg.socketId === this.selfSocketId);

    const bubble = document.createElement('div');
    bubble.className = isSelf ? 'chat-msg is-self' : 'chat-msg';

    const header = document.createElement('div');
    header.className = 'chat-msg-header';

    const author = document.createElement('span');
    author.className = 'chat-msg-author';
    author.textContent = isSelf ? 'You' : (msg.displayName || 'Guest');

    const time = document.createElement('span');
    time.className = 'chat-msg-time';
    time.textContent = formatMessageTime(msg.timestamp);

    const body = document.createElement('div');
    body.className = 'chat-msg-text';
    body.textContent = String(msg.text || '');

    header.append(author, time);
    bubble.append(header, body);
    this.containerEl.appendChild(bubble);
    this.#trimOldMessages();

    if (shouldStick || isSelf) {
      this.#scrollToBottom();
    }

    if (!isSelf && !this.isVisible()) {
      this.unreadCount += 1;
      this.onUnreadChange(this.unreadCount);
    }
  }

  addSystemMessage(msg) {
    const shouldStick = this.#isNearBottom();

    const row = document.createElement('div');
    row.className = 'chat-system';

    const timeStr = formatMessageTime(msg.timestamp);
    row.textContent = `${msg.text} · ${timeStr}`;

    this.containerEl.appendChild(row);
    this.#trimOldMessages();

    if (shouldStick) {
      this.#scrollToBottom();
    }
  }

  markRead() {
    if (this.unreadCount === 0) return;
    this.unreadCount = 0;
    this.onUnreadChange(0);
    this.#scrollToBottom();
  }

  clear() {
    while (this.containerEl.firstChild) {
      this.containerEl.removeChild(this.containerEl.firstChild);
    }
    this.unreadCount = 0;
    this.onUnreadChange(0);
  }
}
