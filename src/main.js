import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open } from "@tauri-apps/plugin-dialog";
import "./style.css";
import { ClaudeTab } from "./terminal.js";
import { h, toast, askText, baseName, parentDir, samePath, friendlyDate, fileIcon } from "./ui.js";

const $ = (id) => document.getElementById(id);

const state = {
  /** Pastas que a pessoa adicionou. */
  favorites: JSON.parse(localStorage.getItem("favorites") || "null"),
  /** Pastas de conversas antigas que a pessoa tirou da lista. */
  hidden: JSON.parse(localStorage.getItem("hiddenFolders") || "[]"),
  sessions: [],
  currentFolder: null,
  /** @type {ClaudeTab[]} */
  tabs: [],
  activeTab: "home", // "home" ou uma ClaudeTab
  home: null,
};

function save() {
  localStorage.setItem("favorites", JSON.stringify(state.favorites));
  localStorage.setItem("hiddenFolders", JSON.stringify(state.hidden));
}

/* ---------------- Pastas e conversas (barra lateral) ---------------- */

function folderLabel(path) {
  if (state.home && samePath(path, state.home)) return "Pasta pessoal";
  return baseName(path);
}

/** Pastas adicionadas + pastas onde já houve conversas (sem repetir). */
function allFolders() {
  const list = [...state.favorites];
  for (const s of state.sessions) {
    if (!s.cwdExists) continue;
    if (list.some((p) => samePath(p, s.cwd))) continue;
    if (state.hidden.some((p) => samePath(p, s.cwd))) continue;
    list.push(s.cwd);
  }
  return list;
}

function renderFolders() {
  const ul = $("folder-list");
  ul.replaceChildren();
  for (const path of allFolders()) {
    const remove = h(
      "button",
      {
        class: "remove",
        title: "Tirar da lista (a pasta não é apagada)",
        onclick: (e) => {
          e.stopPropagation();
          removeFolder(path);
        },
      },
      "✕",
    );
    const active = state.currentFolder && samePath(path, state.currentFolder);
    ul.append(
      h(
        "li",
        { class: `side-item${active ? " active" : ""}`, title: path, onclick: () => openFolder(path) },
        "📁",
        h("div", { class: "label" }, h("div", { class: "title" }, folderLabel(path))),
        remove,
      ),
    );
  }
  if (!ul.children.length) ul.append(h("li", { class: "side-empty" }, "Nenhuma pasta ainda."));
}

function renderSessions() {
  const ul = $("session-list");
  ul.replaceChildren();
  const visible = state.sessions.filter((s) => s.cwdExists).slice(0, 40);
  for (const s of visible) {
    ul.append(
      h(
        "li",
        { class: "side-item", title: `${s.title}\n${s.cwd}`, onclick: () => resumeSession(s) },
        "💬",
        h(
          "div",
          { class: "label" },
          h("div", { class: "title" }, s.title),
          h("div", { class: "sub" }, `${folderLabel(s.cwd)} · ${friendlyDate(s.modified)}`),
        ),
      ),
    );
  }
  if (!visible.length) ul.append(h("li", { class: "side-empty" }, "Nenhuma conversa ainda."));
}

async function refreshSessions() {
  try {
    state.sessions = await invoke("list_sessions");
  } catch (err) {
    console.error(err);
  }
  renderFolders();
  renderSessions();
  if (state.currentFolder) renderFolderSessions();
}

async function addFolder() {
  const path = await open({ directory: true, title: "Escolha uma pasta" });
  if (!path) return;
  if (!state.favorites.some((p) => samePath(p, path))) state.favorites.push(path);
  state.hidden = state.hidden.filter((p) => !samePath(p, path));
  save();
  openFolder(path);
}

/** Cria uma pasta dentro da pasta aberta, coloca na lista da esquerda e entra nela. */
async function newFolder() {
  const parent = state.currentFolder;
  if (!parent) return;
  let created = null;
  await askText({
    title: `Nova pasta dentro de "${folderLabel(parent)}"`,
    placeholder: "Nome da pasta (ex.: Receitas)",
    confirmLabel: "Criar pasta",
    onSubmit: async (name) => {
      try {
        created = await invoke("create_dir", { parent, name });
      } catch (err) {
        return String(err);
      }
    },
  });
  if (!created) return;
  if (!state.favorites.some((p) => samePath(p, created))) state.favorites.push(created);
  save();
  toast(`✔ Pasta "${baseName(created)}" criada`);
  openFolder(created);
}

function removeFolder(path) {
  state.favorites = state.favorites.filter((p) => !samePath(p, path));
  if (state.sessions.some((s) => samePath(s.cwd, path))) state.hidden.push(path);
  save();
  if (state.currentFolder && samePath(state.currentFolder, path)) {
    state.currentFolder = null;
    renderHome();
  }
  renderFolders();
}

/* ---------------- Tela da pasta ---------------- */

function openFolder(path) {
  state.currentFolder = path;
  activate("home");
  renderHome();
  renderFolders();
}

function renderHome() {
  const has = !!state.currentFolder;
  $("empty-state").hidden = has;
  $("folder-view").hidden = !has;
  if (!has) return;
  $("folder-name").textContent = folderLabel(state.currentFolder);
  $("folder-path").textContent = state.currentFolder;
  $("go-up").disabled = !parentDir(state.currentFolder);
  renderFolderSessions();
  renderFiles();
}

function sessionsIn(path) {
  return state.sessions.filter((s) => samePath(s.cwd, path));
}

function renderFolderSessions() {
  const list = sessionsIn(state.currentFolder);
  $("folder-sessions-block").hidden = list.length === 0;
  $("continue-claude").hidden = list.length === 0;
  const ul = $("folder-sessions");
  ul.replaceChildren(
    ...list.slice(0, 8).map((s) =>
      h(
        "li",
        { onclick: () => resumeSession(s), title: "Clique para continuar esta conversa" },
        "💬",
        h("span", { class: "title" }, s.title),
        h("span", { class: "when" }, friendlyDate(s.modified)),
      ),
    ),
  );
}

async function renderFiles() {
  const folder = state.currentFolder;
  const grid = $("file-grid");
  let entries;
  try {
    entries = await invoke("list_dir", { path: folder });
  } catch (err) {
    grid.replaceChildren(h("div", { class: "file-empty" }, String(err)));
    return;
  }
  if (folder !== state.currentFolder) return; // mudou de pasta enquanto carregava
  if (!entries.length) {
    grid.replaceChildren(h("div", { class: "file-empty" }, "Pasta vazia. Arraste arquivos para cá! 📥"));
    return;
  }
  grid.replaceChildren(
    ...entries.map((entry) =>
      h(
        "div",
        {
          class: "file",
          title: entry.isDir ? "Clique duas vezes para entrar na pasta" : "Clique duas vezes para abrir",
          ondblclick: () => (entry.isDir ? openFolder(entry.path) : invoke("open_path", { path: entry.path })),
        },
        h("div", { class: "icon" }, fileIcon(entry)),
        h("div", { class: "name" }, entry.name),
      ),
    ),
  );
}

/* ---------------- Abas de conversa ---------------- */

function activate(target) {
  state.activeTab = target;
  $("home-view").hidden = target !== "home";
  for (const tab of state.tabs) (tab === target ? tab.show() : tab.hide());
  renderTabs();
  if (target === "home") renderHome();
}

function renderTabs() {
  const nav = $("tabs");
  const homeBtn = h(
    "button",
    { class: `tab${state.activeTab === "home" ? " active" : ""}`, onclick: () => activate("home") },
    "🏠 Início",
  );
  nav.replaceChildren(
    homeBtn,
    ...state.tabs.map((tab) =>
      h(
        "button",
        {
          class: `tab${state.activeTab === tab ? " active" : ""}${tab.alive ? "" : " ended"}`,
          title: tab.cwd,
          onclick: () => activate(tab),
        },
        h("span", { class: "dot" }, "● "),
        tab.title,
      ),
    ),
  );
}

async function openTab({ cwd, args, title, sessionId }) {
  const tab = new ClaudeTab({
    cwd,
    args,
    title,
    sessionId,
    onExit: () => {
      renderTabs();
      refreshSessions();
    },
    onClose: (closed) => {
      state.tabs = state.tabs.filter((t) => t !== closed);
      activate(state.tabs[state.tabs.length - 1] ?? "home");
      refreshSessions();
    },
    onFilesAdded: () => {},
  });
  state.tabs.push(tab);
  $("term-views").append(tab.el);
  activate(tab);
  await tab.start();
  renderTabs();
}

function startClaude(args) {
  const cwd = state.currentFolder;
  if (!cwd) return;
  openTab({ cwd, args, title: folderLabel(cwd) });
}

function resumeSession(session) {
  const existing = state.tabs.find((t) => t.sessionId === session.id && t.alive);
  if (existing) return activate(existing);
  const short = session.title.length > 28 ? session.title.slice(0, 28) + "…" : session.title;
  openTab({ cwd: session.cwd, args: ["--resume", session.id], title: short, sessionId: session.id });
}

/* ---------------- Arrastar e soltar ---------------- */

function dropTarget() {
  if (state.activeTab !== "home") return state.activeTab.cwd;
  return state.currentFolder;
}

async function setupDragDrop() {
  const overlay = $("drop-overlay");
  await getCurrentWebview().onDragDropEvent(async (event) => {
    const { type } = event.payload;
    if (type === "enter" || type === "over") {
      const target = dropTarget();
      $("drop-target").textContent = target ? folderLabel(target) : "— escolha uma pasta primeiro —";
      overlay.hidden = false;
    } else if (type === "leave") {
      overlay.hidden = true;
    } else if (type === "drop") {
      overlay.hidden = true;
      const paths = event.payload.paths || [];
      const target = dropTarget();
      if (!paths.length) return;
      if (!target) return toast("Escolha uma pasta na lista da esquerda antes de soltar arquivos.", true);

      if (state.activeTab !== "home") {
        // Numa conversa: copia e já menciona os arquivos na mensagem.
        await state.activeTab.addFiles(paths);
        return;
      }
      try {
        const names = await invoke("copy_into", { paths, dest: target });
        toast(`✔ ${names.length === 1 ? `"${names[0]}" copiado` : `${names.length} arquivos copiados`} para ${folderLabel(target)}`);
        renderFiles();
      } catch (err) {
        toast(String(err), true);
      }
    }
  });
}

/* ---------------- Início ---------------- */

async function init() {
  const dirs = await invoke("known_dirs");
  state.home = dirs.home;
  if (!Array.isArray(state.favorites)) {
    // Primeira vez: sugere Documentos e Área de Trabalho.
    state.favorites = [dirs.documents, dirs.desktop].filter(Boolean);
    save();
  }

  $("add-folder").addEventListener("click", addFolder);
  $("start-claude").addEventListener("click", () => startClaude([]));
  $("continue-claude").addEventListener("click", () => startClaude(["--continue"]));
  $("new-folder").addEventListener("click", newFolder);
  $("open-explorer").addEventListener("click", () => invoke("open_path", { path: state.currentFolder }));
  $("go-up").addEventListener("click", () => {
    const up = parentDir(state.currentFolder);
    if (up) openFolder(up);
  });

  const claudePath = await invoke("check_claude");
  if (!claudePath) {
    const banner = $("banner");
    banner.hidden = false;
    banner.append(
      "⚠️ Não encontrei o Claude Code neste computador. Para instalar, abra o PowerShell, cole ",
      h("code", {}, "irm https://claude.ai/install.ps1 | iex"),
      " e aperte Enter. Depois feche e abra este app de novo.",
    );
  }

  renderFolders();
  renderSessions();
  renderHome();
  await refreshSessions();
  await setupDragDrop();

  // Atualiza a lista de conversas de tempos em tempos.
  setInterval(refreshSessions, 20000);
  window.addEventListener("focus", () => {
    refreshSessions();
    if (state.activeTab === "home" && state.currentFolder) renderFiles();
  });
}

init();
