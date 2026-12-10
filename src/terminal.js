// Uma aba de conversa: terminal xterm.js ligado ao `claude` rodando no Rust,
// com botões grandes e uma caixa de texto para escrever com calma.
import { invoke, Channel } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { h, toast, quoteName } from "./ui.js";
import { configFlags, configLabel } from "./settings.js";

const KEYS = {
  enter: "\r",
  esc: "\x1b",
  up: "\x1b[A",
  down: "\x1b[B",
};

const THEME = {
  background: "#1f1e1c",
  foreground: "#ece8e1",
  cursor: "#c96442",
  selectionBackground: "#5a4a40",
};

export function getFontSize() {
  return Number(localStorage.getItem("fontSize")) || 16;
}

export class ClaudeTab {
  /**
   * @param {{cwd: string, args: string[], title: string, sessionId?: string,
   *          onExit: () => void, onClose: (tab: ClaudeTab) => void,
   *          onFilesAdded: () => void}} opts
   */
  constructor(opts) {
    this.opts = opts;
    this.cwd = opts.cwd;
    this.title = opts.title;
    this.sessionId = opts.sessionId;
    this.ptyId = null;
    this.alive = false;

    this.term = new Terminal({
      fontFamily: "'Cascadia Mono', Consolas, monospace",
      fontSize: getFontSize(),
      cursorBlink: true,
      scrollback: 5000,
      theme: THEME,
    });
    this.fit = new FitAddon();
    this.term.loadAddon(this.fit);

    this.el = this.#build();
  }

  #build() {
    const tool = (label, title, onClick, cls = "") =>
      h("button", { class: `tool ${cls}`, title, onclick: onClick }, label);

    this.liveButtons = [
      tool("✔ Confirmar", "Aperta Enter: confirma a opção destacada", () => this.send(KEYS.enter), "yes"),
      tool("▲", "Sobe uma opção", () => this.send(KEYS.up)),
      tool("▼", "Desce uma opção", () => this.send(KEYS.down)),
      tool("■ Parar", "Aperta Esc: interrompe o que o Claude está fazendo", () => this.send(KEYS.esc), "stop"),
      tool("📎 Anexar arquivo", "Copia um arquivo para esta pasta e menciona na mensagem", () => this.attach()),
      tool("🧹 Nova conversa", "Começa do zero nesta mesma pasta (/clear)", () => this.submit("/clear")),
      tool("📊 Limite do plano", "Mostra quanto ainda resta do limite do seu plano (/usage)", () => this.submit("/usage")),
    ];
    this.modelInfo = h("span", { class: "model-info", title: "Mude em ⚙️ Configurações" });

    const toolbar = h(
      "div",
      { class: "toolbar" },
      ...this.liveButtons,
      h("span", { class: "spacer" }),
      this.modelInfo,
      tool("📂 Pasta", "Abrir esta pasta no Explorador", () => invoke("open_path", { path: this.cwd })),
      tool("A−", "Letra menor", () => this.zoom(-1)),
      tool("A+", "Letra maior", () => this.zoom(+1)),
      tool("✖ Fechar", "Fecha esta conversa (ela continua salva)", () => this.close()),
    );

    this.host = h("div", { class: "term-host" });
    const wrap = h("div", { class: "term-wrap" }, this.host);

    this.endedBar = h(
      "div",
      { class: "ended-bar", hidden: true },
      h("span", {}, "Esta conversa terminou. Ela continua salva e pode ser retomada."),
      h("button", { class: "primary", onclick: () => this.restart() }, "↺ Continuar conversa"),
      h("button", { class: "secondary", onclick: () => this.close() }, "Fechar aba"),
    );

    this.input = h("textarea", {
      rows: 2,
      placeholder: "Escreva aqui sua mensagem para o Claude… (Enter envia, Shift+Enter pula linha)",
    });
    this.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        this.sendComposer();
      }
    });
    this.sendBtn = h("button", { class: "primary", onclick: () => this.sendComposer() }, "Enviar ➤");
    const composer = h("div", { class: "composer" }, this.input, this.sendBtn);

    return h("section", { class: "term-view" }, toolbar, wrap, this.endedBar, composer);
  }

  /** Chamado depois que `this.el` já está na página. */
  async start() {
    this.term.open(this.host);
    this.#setupClipboard();
    this.term.onData((data) => this.send(data));
    this.resizeObserver = new ResizeObserver(() => this.refit());
    this.resizeObserver.observe(this.host);
    this.refit();
    await this.#spawn(this.opts.args);
  }

  async #spawn(args) {
    const channel = new Channel();
    channel.onmessage = (msg) => {
      if (msg.kind === "data") {
        this.term.write(msg.data);
      } else if (msg.kind === "exit") {
        this.#ended();
      }
    };
    try {
      // Modelo e esforço escolhidos em Configurações.
      this.modelInfo.textContent = configLabel();
      this.ptyId = await invoke("pty_spawn", {
        cwd: this.cwd,
        args: [...args, ...configFlags()],
        cols: this.term.cols,
        rows: this.term.rows,
        onEvent: channel,
      });
      this.alive = true;
      this.#setLive(true);
      this.term.focus();
    } catch (err) {
      this.term.write(`\r\n\x1b[31m${err}\x1b[0m\r\n`);
      this.#ended();
    }
  }

  #ended() {
    this.alive = false;
    this.ptyId = null;
    this.#setLive(false);
    this.opts.onExit();
  }

  #setLive(live) {
    for (const b of this.liveButtons) b.disabled = !live;
    this.input.disabled = !live;
    this.sendBtn.disabled = !live;
    this.endedBar.hidden = live;
  }

  async restart() {
    this.term.write("\r\n\x1b[2m— retomando a conversa —\x1b[0m\r\n");
    const args = this.sessionId ? ["--resume", this.sessionId] : ["--continue"];
    await this.#spawn(args);
  }

  /** Ctrl+C copia (se houver seleção) e Ctrl+V cola texto. Se o que estiver
   *  copiado for uma imagem, o Ctrl+V vai direto para o Claude, que sabe ler imagens. */
  #setupClipboard() {
    this.term.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown" || !e.ctrlKey) return true;
      const key = e.key.toLowerCase();
      if (key === "c" && this.term.hasSelection()) {
        navigator.clipboard.writeText(this.term.getSelection());
        this.term.clearSelection();
        return false;
      }
      if (key === "v") {
        e.preventDefault();
        navigator.clipboard
          .readText()
          .catch(() => "")
          .then((text) => (text ? this.term.paste(text) : this.send("\x16")));
        return false;
      }
      return true;
    });
  }

  send(data) {
    if (!this.alive || this.ptyId == null) return Promise.resolve();
    return invoke("pty_write", { id: this.ptyId, data }).catch(() => {});
  }

  /** Digita um texto e aperta Enter. O Enter vai separado para o Claude não
   *  achar que ele faz parte de um texto colado. */
  async submit(text) {
    const multiline = text.includes("\n");
    await this.send(multiline ? `\x1b[200~${text}\x1b[201~` : text);
    await new Promise((r) => setTimeout(r, 120));
    await this.send(KEYS.enter);
  }

  async sendComposer() {
    const text = this.input.value.trim();
    if (!text || !this.alive) return;
    this.input.value = "";
    await this.submit(text);
    this.term.scrollToBottom();
    this.input.focus();
  }

  async attach() {
    const picked = await open({ multiple: true, title: "Escolha os arquivos para enviar ao Claude" });
    if (!picked || picked.length === 0) return;
    await this.addFiles(Array.isArray(picked) ? picked : [picked]);
  }

  /** Copia arquivos para a pasta da conversa e coloca os nomes na caixa de mensagem. */
  async addFiles(paths) {
    try {
      const names = await invoke("copy_into", { paths, dest: this.cwd });
      toast(`✔ ${names.length === 1 ? "Arquivo copiado" : `${names.length} arquivos copiados`} para a pasta da conversa`);
      const mention = names.map(quoteName).join(" ");
      const sep = this.input.value && !this.input.value.endsWith(" ") ? " " : "";
      this.input.value += `${sep}${mention} `;
      this.input.focus();
      this.opts.onFilesAdded();
    } catch (err) {
      toast(String(err), true);
    }
  }

  zoom(delta) {
    const size = Math.min(28, Math.max(11, getFontSize() + delta));
    localStorage.setItem("fontSize", String(size));
    this.term.options.fontSize = size;
    this.refit();
  }

  refit() {
    if (!this.host.offsetWidth || !this.host.offsetHeight) return; // aba escondida
    this.fit.fit();
    if (this.alive && this.ptyId != null) {
      invoke("pty_resize", { id: this.ptyId, cols: this.term.cols, rows: this.term.rows }).catch(() => {});
    }
  }

  show() {
    this.el.hidden = false;
    requestAnimationFrame(() => {
      this.refit();
      this.term.focus();
    });
  }

  hide() {
    this.el.hidden = true;
  }

  close() {
    if (this.alive && this.ptyId != null) invoke("pty_kill", { id: this.ptyId }).catch(() => {});
    this.resizeObserver?.disconnect();
    this.term.dispose();
    this.el.remove();
    this.opts.onClose(this);
  }
}
