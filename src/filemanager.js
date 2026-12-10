// Gerenciador de arquivos da pasta aberta: seleção, menu do botão direito,
// arrastar para mover, recortar/copiar/colar, renomear e mandar para a Lixeira.
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  h,
  toast,
  askText,
  confirmBox,
  showMenu,
  isModalOpen,
  baseName,
  parentDir,
  samePath,
  isInside,
  fileIcon,
} from "./ui.js";

/**
 * @param {{
 *   folder: () => string | null,          // pasta aberta
 *   isVisible: () => boolean,             // tela da pasta está aparecendo?
 *   openFolder: (path: string) => void,
 *   label: (path: string) => string,      // nome amigável da pasta
 *   startClaudeIn: (path: string) => void,
 *   addToSidebar: (path: string) => void,
 *   hasSessionsIn: (path: string) => boolean,
 *   pathChanged: (oldPath: string, newPath: string | null) => void,
 * }} app
 */
export function createFileManager(app) {
  const grid = document.getElementById("file-grid");
  const view = document.getElementById("folder-view");

  /** @type {{name: string, path: string, isDir: boolean}[]} */
  let entries = [];
  let selected = new Set();
  /** @type {{mode: "cut" | "copy", paths: string[]} | null} */
  let clipboard = null;

  const entryOf = (path) => entries.find((e) => e.path === path);
  const what = (paths) => (paths.length === 1 ? `"${baseName(paths[0])}"` : `${paths.length} itens`);
  const done = (paths, singular, plural) => `${what(paths)} ${paths.length === 1 ? singular : plural}`;

  /* ---------------- Desenhar ---------------- */

  async function render(selectAfter) {
    const folder = app.folder();
    if (!folder) return;
    let list;
    try {
      list = await invoke("list_dir", { path: folder });
    } catch (err) {
      entries = [];
      grid.replaceChildren(h("div", { class: "file-empty" }, String(err)));
      return;
    }
    if (folder !== app.folder()) return; // mudou de pasta enquanto carregava
    const sameAsBefore =
      grid.dataset.folder === folder &&
      JSON.stringify(list.map((e) => [e.path, e.isDir])) === JSON.stringify(entries.map((e) => [e.path, e.isDir]));
    entries = list;
    if (selectAfter) selected = new Set(selectAfter);
    selected = new Set([...selected].filter((p) => entries.some((e) => e.path === p)));
    if (sameAsBefore && grid.querySelector(".file")) {
      paint(); // nada mudou: não redesenha (evita piscar e não atrapalha o duplo clique)
      return;
    }
    grid.dataset.folder = folder;

    if (!entries.length) {
      grid.replaceChildren(
        h(
          "div",
          { class: "file-empty" },
          "Pasta vazia. Arraste arquivos para cá 📥 ou clique com o botão direito para criar uma pasta.",
        ),
      );
      return;
    }
    grid.replaceChildren(
      ...entries.map((entry) =>
        h(
          "div",
          {
            class: "file",
            "data-path": entry.path,
            "data-drop": entry.isDir ? entry.path : null,
            title: entry.isDir ? "Clique duas vezes para entrar na pasta" : "Clique duas vezes para abrir",
          },
          h("div", { class: "icon" }, fileIcon(entry)),
          h("div", { class: "name" }, entry.name),
        ),
      ),
    );
    paint();
  }

  function paint() {
    const cut = clipboard?.mode === "cut" ? clipboard.paths : [];
    for (const el of grid.querySelectorAll(".file")) {
      el.classList.toggle("selected", selected.has(el.dataset.path));
      el.classList.toggle("cut", cut.includes(el.dataset.path));
    }
  }

  function select(paths) {
    selected = new Set(paths);
    paint();
  }

  function reset() {
    selected.clear();
  }

  /* ---------------- Ações ---------------- */

  function openEntry(entry) {
    if (!entry) return;
    if (entry.isDir) app.openFolder(entry.path);
    else invoke("open_path", { path: entry.path }).catch((err) => toast(String(err), true));
  }

  /** Avisa que conversas do Claude naquela pasta vão sumir da lista. */
  async function okToRelocate(paths, verb) {
    const withSessions = paths.filter((p) => app.hasSessionsIn(p));
    if (!withSessions.length) return true;
    return confirmBox({
      title: `${verb[0].toUpperCase()}${verb.slice(1)} mesmo assim?`,
      message:
        `${what(withSessions)} tem conversas do Claude. Depois de ${verb}, essas conversas antigas ` +
        `não vão mais aparecer na lista (os arquivos continuam todos aqui).`,
      confirmLabel: `Sim, ${verb}`,
    });
  }

  async function transfer(paths, dest, mode) {
    if (!paths.length) return;
    try {
      if (mode === "move") {
        if (!(await okToRelocate(paths, "mover"))) return;
        const moved = await invoke("move_into", { paths, dest });
        paths.forEach((old, i) => {
          if (!samePath(old, moved[i])) app.pathChanged(old, moved[i]);
        });
        toast(`✔ ${done(paths, "movido", "movidos")} para ${app.label(dest)}`);
      } else {
        await invoke("copy_into", { paths, dest, duplicate: mode === "duplicate" });
        toast(`✔ ${done(paths, "copiado", "copiados")} para ${app.label(dest)}`);
      }
    } catch (err) {
      toast(String(err), true);
    }
    await render();
  }

  async function pickAndTransfer(paths, mode) {
    const dest = await open({
      directory: true,
      title: mode === "move" ? "Para qual pasta mover?" : "Para qual pasta copiar?",
      defaultPath: app.folder() ?? undefined,
    });
    if (dest) await transfer(paths, dest, mode);
  }

  function setClipboard(mode, paths) {
    clipboard = { mode, paths };
    paint();
    toast(
      `${mode === "cut" ? "✂️ Recortado" : "📑 Copiado"}: ${what(paths)}. ` +
        "Agora clique com o botão direito onde quer colocar e escolha Colar.",
    );
  }

  async function paste(dest) {
    if (!clipboard) return;
    const { mode, paths } = clipboard;
    if (mode === "cut") {
      clipboard = null;
      await transfer(paths, dest, "move");
    } else {
      await transfer(paths, dest, "duplicate");
    }
  }

  async function newFolder(parent) {
    let created = null;
    await askText({
      title: `Nova pasta dentro de "${app.label(parent)}"`,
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
    toast(`✔ Pasta "${baseName(created)}" criada`);
    if (!samePath(parent, app.folder() ?? "")) app.openFolder(parent);
    await render([created]);
  }

  async function rename(entry) {
    if (!entry) return;
    if (!(await okToRelocate([entry.path], "renomear"))) return;
    let renamed = null;
    await askText({
      title: entry.isDir ? "Novo nome da pasta" : "Novo nome do arquivo",
      value: entry.name,
      selectStem: !entry.isDir,
      confirmLabel: "Renomear",
      onSubmit: async (name) => {
        try {
          renamed = await invoke("rename_path", { path: entry.path, newName: name });
        } catch (err) {
          return String(err);
        }
      },
    });
    if (!renamed || samePath(renamed, entry.path) && baseName(renamed) === entry.name) return;
    app.pathChanged(entry.path, renamed);
    await render([renamed]);
  }

  async function del(paths) {
    if (!paths.length) return;
    const withSessions = paths.some((p) => app.hasSessionsIn(p));
    const ok = await confirmBox({
      title: `Mandar ${what(paths)} para a Lixeira?`,
      message:
        "Se mudar de ideia, dá para recuperar depois abrindo a Lixeira do Windows." +
        (withSessions ? " As conversas do Claude dessa pasta vão sumir da lista." : ""),
      confirmLabel: "🗑️ Mandar para a Lixeira",
      danger: true,
    });
    if (!ok) return;
    try {
      await invoke("trash_paths", { paths });
      paths.forEach((p) => app.pathChanged(p, null));
      toast(`🗑️ ${done(paths, "foi para a Lixeira", "foram para a Lixeira")}`);
    } catch (err) {
      toast(String(err), true);
    }
    selected.clear();
    await render();
  }

  /* ---------------- Menus do botão direito ---------------- */

  function selectionMenu(x, y) {
    const paths = [...selected];
    const single = paths.length === 1 ? entryOf(paths[0]) : null;
    showMenu(x, y, [
      single && { icon: single.isDir ? "📂" : "📄", label: "Abrir", hint: "Enter", action: () => openEntry(single) },
      single?.isDir && { icon: "▶", label: "Iniciar Claude Code aqui", action: () => app.startClaudeIn(single.path) },
      single?.isDir && { icon: "📌", label: "Mostrar na barra lateral", action: () => app.addToSidebar(single.path) },
      "-",
      { icon: "✂️", label: "Recortar", hint: "Ctrl+X", action: () => setClipboard("cut", paths) },
      { icon: "📑", label: "Copiar", hint: "Ctrl+C", action: () => setClipboard("copy", paths) },
      single?.isDir && clipboard && { icon: "📋", label: "Colar dentro desta pasta", action: () => paste(single.path) },
      "-",
      single && { icon: "✏️", label: "Renomear", hint: "F2", action: () => rename(single) },
      { icon: "➡️", label: "Mover para…", action: () => pickAndTransfer(paths, "move") },
      { icon: "⧉", label: "Copiar para…", action: () => pickAndTransfer(paths, "copy") },
      single && { icon: "🔍", label: "Mostrar no Explorador", action: () => invoke("reveal_path", { path: single.path }) },
      "-",
      {
        icon: "🗑️",
        label: paths.length > 1 ? `Apagar ${paths.length} itens` : "Apagar",
        hint: "Delete",
        danger: true,
        action: () => del(paths),
      },
    ]);
  }

  function backgroundMenu(x, y) {
    const folder = app.folder();
    showMenu(x, y, [
      { icon: "📁", label: "Nova pasta", hint: "Ctrl+Shift+N", action: () => newFolder(folder) },
      clipboard && { icon: "📋", label: `Colar aqui (${what(clipboard.paths)})`, hint: "Ctrl+V", action: () => paste(folder) },
      "-",
      { icon: "▶", label: "Iniciar Claude Code aqui", action: () => app.startClaudeIn(folder) },
      { icon: "☑️", label: "Selecionar tudo", hint: "Ctrl+A", action: () => select(entries.map((e) => e.path)) },
      { icon: "🔄", label: "Atualizar", hint: "F5", action: () => render() },
      { icon: "📂", label: "Abrir no Explorador", action: () => invoke("open_path", { path: folder }) },
    ]);
  }

  view.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    const tile = e.target.closest(".file");
    if (tile) {
      if (!selected.has(tile.dataset.path)) select([tile.dataset.path]);
      selectionMenu(e.clientX, e.clientY);
    } else {
      select([]);
      backgroundMenu(e.clientX, e.clientY);
    }
  });

  /* ---------------- Mouse: selecionar e arrastar ---------------- */

  view.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    const tile = e.target.closest(".file");
    if (!tile) {
      if (!e.ctrlKey && !e.target.closest("button")) select([]);
      return;
    }
    e.preventDefault(); // não selecionar texto
    const path = tile.dataset.path;
    if (e.detail >= 2 && !e.ctrlKey) {
      openEntry(entryOf(path)); // duplo clique
      return;
    }
    const wasSelected = selected.has(path);
    if (!e.ctrlKey && !wasSelected) select([path]);

    const startX = e.clientX;
    const startY = e.clientY;
    const onMove = (ev) => {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 6) return;
      cleanup();
      if (!selected.has(path)) select([...selected, path]);
      beginDrag([...selected], ev);
    };
    const onUp = () => {
      cleanup();
      if (e.ctrlKey) {
        if (selected.has(path)) selected.delete(path);
        else selected.add(path);
        paint();
      } else if (wasSelected && selected.size > 1) {
        select([path]);
      }
    };
    const cleanup = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  });

  /** Arrastar dentro do app: solta em uma pasta (grade, barra lateral ou ⬆).
   *  Move; com Ctrl apertado, copia. */
  function beginDrag(paths, ev) {
    const ghost = h("div", { class: "drag-ghost" });
    document.body.append(ghost);
    document.body.classList.add("dragging");
    let target = null;
    let copy = false;

    const update = (x, y, ctrl) => {
      copy = ctrl;
      ghost.style.left = `${x + 16}px`;
      ghost.style.top = `${y + 16}px`;
      const el = document.elementFromPoint(x, y)?.closest("[data-drop]");
      const dest = el?.dataset.drop;
      const valid =
        dest &&
        !paths.some((p) => samePath(p, dest) || isInside(dest, p)) &&
        !paths.every((p) => samePath(parentDir(p) ?? "", dest));
      target?.el.classList.remove("drop-hover");
      target = valid ? { el, dest } : null;
      target?.el.classList.add("drop-hover");
      ghost.classList.toggle("no-target", !target);
      ghost.textContent = target
        ? `${copy ? "Copiar" : "Mover"} ${what(paths)} para ${app.label(target.dest)}`
        : `${what(paths)} — solte em cima de uma pasta`;
    };
    const onMove = (e) => update(e.clientX, e.clientY, e.ctrlKey);
    const onUp = () => {
      const t = target;
      cleanup();
      if (t) transfer(paths, t.dest, copy ? "copy" : "move");
    };
    const onKey = (e) => {
      if (e.key === "Escape") {
        target?.el.classList.remove("drop-hover");
        target = null;
        cleanup();
      }
    };
    const cleanup = () => {
      ghost.remove();
      document.body.classList.remove("dragging");
      target?.el.classList.remove("drop-hover");
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("keydown", onKey, true);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("keydown", onKey, true);
    update(ev.clientX, ev.clientY, ev.ctrlKey);
  }

  /* ---------------- Teclado (atalhos do Explorer) ---------------- */

  window.addEventListener("keydown", (e) => {
    if (!app.isVisible() || isModalOpen() || document.querySelector(".ctx-menu")) return;
    if (e.target.closest?.("input, textarea")) return;
    const paths = [...selected];
    const key = e.key.toLowerCase();
    const folder = app.folder();

    if (e.ctrlKey && e.shiftKey && key === "n") newFolder(folder);
    else if (e.ctrlKey && key === "a") select(entries.map((x) => x.path));
    else if (e.ctrlKey && key === "c" && paths.length) setClipboard("copy", paths);
    else if (e.ctrlKey && key === "x" && paths.length) setClipboard("cut", paths);
    else if (e.ctrlKey && key === "v" && clipboard) paste(folder);
    else if (key === "delete" && paths.length) del(paths);
    else if (key === "f2" && paths.length === 1) rename(entryOf(paths[0]));
    else if (key === "f5") render();
    else if (key === "enter" && paths.length === 1) openEntry(entryOf(paths[0]));
    else if (key === "escape") select([]);
    else if (key === "backspace" && parentDir(folder)) app.openFolder(parentDir(folder));
    else return;
    e.preventDefault();
  });

  return { render, reset, newFolder };
}
