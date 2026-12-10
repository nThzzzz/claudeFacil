import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open } from "@tauri-apps/plugin-dialog";
import "./style.css";
import { ClaudeTab } from "./terminal.js";
import { createFileManager } from "./filemanager.js";
import { createUsageView } from "./usage.js";
import { renderSettings } from "./settings.js";
import { h, toast, showMenu, baseName, parentDir, samePath, isInside, friendlyDate } from "./ui.js";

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
  activeTab: "home", // "home", "usage", "settings" ou uma ClaudeTab
  home: null,
};

function save() {
  localStorage.setItem("favorites", JSON.stringify(state.favorites));
  localStorage.setItem("hiddenFolders", JSON.stringify(state.hidden));
}

const files = createFileManager({
  folder: () => state.currentFolder,
  isVisible: () => state.activeTab === "home" && !!state.currentFolder,
  openFolder: (path) => openFolder(path),
  label: (path) => folderLabel(path),
  startClaudeIn: (path) => startClaude(path, []),
  addToSidebar: (path) => addToSidebar(path),
  hasSessionsIn: (path) => state.sessions.some((s) => samePath(s.cwd, path) || isInside(s.cwd, path)),
  pathChanged: (oldPath, newPath) => pathChanged(oldPath, newPath),
});

const usage = createUsageView($("usage-view"), { folderLabel: (p) => folderLabel(p) });

/** A aba ativa é uma conversa (e não Início/Uso/Configurações)? */
const isConversation = (t) => t instanceof ClaudeTab;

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
    const active = state.currentFolder && samePath(path, state.currentFolder);
    ul.append(
      h(
        "li",
        {
          class: `side-item${active ? " active" : ""}`,
          title: `${path}\n(botão direito: mais opções)`,
          "data-drop": path,
          onclick: () => openFolder(path),
          oncontextmenu: (e) => {
            e.preventDefault();
            folderMenu(path, e.clientX, e.clientY);
          },
        },
        "📁",
        h("div", { class: "label" }, h("div", { class: "title" }, folderLabel(path))),
      ),
    );
  }
  if (!ul.children.length) ul.append(h("li", { class: "side-empty" }, "Nenhuma pasta ainda."));
}

function folderMenu(path, x, y) {
  showMenu(x, y, [
    { icon: "📂", label: "Abrir", action: () => openFolder(path) },
    { icon: "▶", label: "Iniciar Claude Code aqui", action: () => startClaude(path, []) },
    { icon: "📁", label: "Nova pasta aqui dentro…", action: () => files.newFolder(path) },
    { icon: "🔍", label: "Abrir no Explorador", action: () => invoke("open_path", { path }) },
    "-",
    { icon: "✕", label: "Tirar da lista (não apaga a pasta)", action: () => removeFolder(path) },
  ]);
}

function renderSessions() {
  const ul = $("session-list");
  ul.replaceChildren();
  const visible = state.sessions.filter((s) => s.cwdExists).slice(0, 40);
  for (const s of visible) {
    ul.append(
      h(
        "li",
        {
          class: "side-item",
          title: `${s.title}\n${s.cwd}`,
          onclick: () => resumeSession(s),
          oncontextmenu: (e) => {
            e.preventDefault();
            showMenu(e.clientX, e.clientY, [
              { icon: "💬", label: "Continuar esta conversa", action: () => resumeSession(s) },
              { icon: "📂", label: "Abrir a pasta da conversa", action: () => openFolder(s.cwd) },
            ]);
          },
        },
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
  addToSidebar(path);
  openFolder(path);
}

function addToSidebar(path) {
  if (!state.favorites.some((p) => samePath(p, path))) state.favorites.push(path);
  state.hidden = state.hidden.filter((p) => !samePath(p, path));
  save();
  renderFolders();
}

function removeFolder(path) {
  state.favorites = state.favorites.filter((p) => !samePath(p, path));
  if (state.sessions.some((s) => samePath(s.cwd, path))) state.hidden.push(path);
  save();
  renderFolders();
}

/** Um arquivo/pasta foi renomeado, movido (newPath) ou apagado (null):
 *  atualiza a barra lateral e a pasta aberta. */
function pathChanged(oldPath, newPath) {
  const remap = (p) => {
    if (samePath(p, oldPath)) return newPath;
    if (isInside(p, oldPath)) return newPath ? newPath + p.slice(oldPath.replace(/[\\/]+$/, "").length) : null;
    return p;
  };
  state.favorites = state.favorites.map(remap).filter(Boolean);
  state.hidden = state.hidden.map(remap).filter(Boolean);
  if (state.currentFolder) {
    const now = remap(state.currentFolder);
    if (now !== state.currentFolder) {
      state.currentFolder = now ?? parentDir(oldPath);
      renderHome();
    }
  }
  save();
  refreshSessions();
}

/* ---------------- Tela da pasta ---------------- */

function openFolder(path) {
  if (!state.currentFolder || !samePath(path, state.currentFolder)) files.reset();
  state.currentFolder = path;
  activate("home");
  renderFolders();
}

function renderHome() {
  const has = !!state.currentFolder;
  $("empty-state").hidden = has;
  $("folder-view").hidden = !has;
  if (!has) return;
  $("folder-name").textContent = folderLabel(state.currentFolder);
  $("folder-path").textContent = state.currentFolder;
  const up = parentDir(state.currentFolder);
  $("go-up").disabled = !up;
  // Dá para soltar arquivos no ⬆ para mandá-los para a pasta de cima.
  if (up) $("go-up").dataset.drop = up;
  else delete $("go-up").dataset.drop;
  renderFolderSessions();
  files.render();
}

function sessionsIn(path) {
  return state.sessions.filter((s) => samePath(s.cwd, path));
}

function renderFolderSessions() {
  const list = sessionsIn(state.currentFolder);
  $("folder-sessions-block").hidden = list.length === 0;
  $("continue-claude").hidden = list.length === 0;
  $("folder-sessions").replaceChildren(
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

/* ---------------- Abas de conversa ---------------- */

function activate(target) {
  state.activeTab = target;
  $("home-view").hidden = target !== "home";
  $("usage-view").hidden = target !== "usage";
  $("settings-view").hidden = target !== "settings";
  for (const tab of state.tabs) (tab === target ? tab.show() : tab.hide());
  renderTabs();
  if (target === "home") renderHome();
  if (target === "usage") usage.show();
  if (target === "settings") renderSettings($("settings-view"));
}

function renderTabs() {
  const fixed = [
    ["home", "🏠 Início"],
    ["usage", "📊 Uso"],
    ["settings", "⚙️ Configurações"],
  ].map(([id, label]) =>
    h("button", { class: `tab fixed${state.activeTab === id ? " active" : ""}`, onclick: () => activate(id) }, label),
  );
  $("tabs").replaceChildren(
    ...fixed,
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

function startClaude(cwd, args) {
  if (!cwd) return;
  openTab({ cwd, args, title: folderLabel(cwd) });
}

function resumeSession(session) {
  const existing = state.tabs.find((t) => t.sessionId === session.id && t.alive);
  if (existing) return activate(existing);
  const short = session.title.length > 28 ? session.title.slice(0, 28) + "…" : session.title;
  openTab({ cwd: session.cwd, args: ["--resume", session.id], title: short, sessionId: session.id });
}

/* ---------------- Arrastar arquivos de fora (Explorer) para o app ---------------- */

async function setupDragDrop() {
  const overlay = $("drop-overlay");
  let hovered = null;

  /** Pasta embaixo do mouse (da grade ou da barra lateral), ou a pasta padrão. */
  const targetAt = (position) => {
    hovered?.classList.remove("drop-hover");
    hovered = null;
    if (position) {
      const ratio = window.devicePixelRatio || 1;
      const el = document.elementFromPoint(position.x / ratio, position.y / ratio)?.closest("[data-drop]");
      if (el) {
        hovered = el;
        el.classList.add("drop-hover");
        return el.dataset.drop;
      }
    }
    return isConversation(state.activeTab) ? state.activeTab.cwd : state.currentFolder;
  };

  await getCurrentWebview().onDragDropEvent(async (event) => {
    const { type, position } = event.payload;
    if (type === "enter" || type === "over") {
      const target = targetAt(position);
      $("drop-target").textContent = target ? folderLabel(target) : "— escolha uma pasta primeiro —";
      overlay.hidden = false;
      return;
    }
    overlay.hidden = true;
    const target = type === "drop" ? targetAt(position) : null;
    hovered?.classList.remove("drop-hover");
    hovered = null;
    if (type !== "drop") return;

    const paths = event.payload.paths || [];
    if (!paths.length) return;
    if (!target) return toast("Escolha uma pasta na lista da esquerda antes de soltar arquivos.", true);

    // Numa conversa, soltando na pasta dela: copia e já menciona os arquivos na mensagem.
    if (isConversation(state.activeTab) && samePath(target, state.activeTab.cwd)) {
      await state.activeTab.addFiles(paths);
      return;
    }
    try {
      const names = await invoke("copy_into", { paths, dest: target });
      toast(
        `✔ ${names.length === 1 ? `"${names[0]}" copiado` : `${names.length} arquivos copiados`} para ${folderLabel(target)}`,
      );
      if (state.currentFolder) files.render();
    } catch (err) {
      toast(String(err), true);
    }
  });
}

/* ---------------- Início ---------------- */

async function init() {
  // Sem o menu do navegador (Voltar, Inspecionar…) e sem recarregar a página por engano.
  document.addEventListener("contextmenu", (e) => {
    if (!e.target.closest("input, textarea")) e.preventDefault();
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "F5" || (e.ctrlKey && e.key.toLowerCase() === "r")) e.preventDefault();
  });

  const dirs = await invoke("known_dirs");
  state.home = dirs.home;
  if (!Array.isArray(state.favorites)) {
    // Primeira vez: sugere Documentos e Área de Trabalho.
    state.favorites = [dirs.documents, dirs.desktop].filter(Boolean);
    save();
  }

  $("add-folder").addEventListener("click", addFolder);
  $("start-claude").addEventListener("click", () => startClaude(state.currentFolder, []));
  $("continue-claude").addEventListener("click", () => startClaude(state.currentFolder, ["--continue"]));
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
  renderTabs();
  renderHome();
  await refreshSessions();
  await setupDragDrop();

  // Atualiza a lista de conversas de tempos em tempos.
  setInterval(refreshSessions, 20000);
  window.addEventListener("focus", () => {
    refreshSessions();
    if (state.activeTab === "home" && state.currentFolder) files.render();
  });
}

init();
