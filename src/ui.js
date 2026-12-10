// Pequenos utilitários de interface.

/** Cria um elemento: h("button", { class: "x", onclick }, "texto", filho...) */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (key === "class") el.className = value;
    else if (value === true) el.setAttribute(key, "");
    else el.setAttribute(key, value);
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

export function toast(message, isError = false) {
  const el = h("div", { class: `toast${isError ? " error" : ""}` }, message);
  document.getElementById("toasts").append(el);
  setTimeout(() => el.remove(), isError ? 7000 : 3500);
}

/**
 * Janelinha que pede um texto. `onSubmit(valor)` devolve uma mensagem de erro
 * (a janela continua aberta mostrando o erro) ou nada (a janela fecha).
 */
export function askText({ title, placeholder = "", value = "", selectStem = false, confirmLabel = "OK", onSubmit }) {
  return new Promise((resolve) => {
    const input = h("input", { type: "text", placeholder, spellcheck: "false" });
    input.value = value;
    const error = h("div", { class: "modal-error", hidden: true });
    const ok = h("button", { class: "primary", type: "submit" }, confirmLabel);
    const cancel = h("button", { class: "secondary", type: "button" }, "Cancelar");

    const close = (result) => {
      backdrop.remove();
      document.removeEventListener("keydown", onKey, true);
      resolve(result);
    };
    const onKey = (e) => {
      if (e.key === "Escape") close(null);
    };

    const form = h(
      "form",
      { class: "modal" },
      h("h2", {}, title),
      input,
      error,
      h("div", { class: "modal-actions" }, cancel, ok),
    );
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      ok.disabled = true;
      const message = await onSubmit(input.value);
      ok.disabled = false;
      if (message) {
        error.textContent = message;
        error.hidden = false;
        input.focus();
        input.select();
      } else {
        close(input.value);
      }
    });
    cancel.addEventListener("click", () => close(null));

    const backdrop = h("div", { class: "modal-backdrop" }, form);
    backdrop.addEventListener("mousedown", (e) => {
      if (e.target === backdrop) close(null);
    });
    document.addEventListener("keydown", onKey, true);
    document.body.append(backdrop);
    input.focus();
    // Ao renomear, seleciona só o nome (sem a extensão), como no Windows.
    const dot = value.lastIndexOf(".");
    input.setSelectionRange(0, selectStem && dot > 0 ? dot : value.length);
  });
}

/** Pergunta "tem certeza?". Resolve true/false. */
export function confirmBox({ title, message, confirmLabel = "OK", danger = false }) {
  return new Promise((resolve) => {
    const close = (result) => {
      backdrop.remove();
      document.removeEventListener("keydown", onKey, true);
      resolve(result);
    };
    const onKey = (e) => {
      if (e.key === "Escape") close(false);
    };
    const ok = h("button", { class: danger ? "primary danger" : "primary", onclick: () => close(true) }, confirmLabel);
    const box = h(
      "div",
      { class: "modal" },
      h("h2", {}, title),
      message && h("p", { class: "modal-text" }, message),
      h("div", { class: "modal-actions" }, h("button", { class: "secondary", onclick: () => close(false) }, "Cancelar"), ok),
    );
    const backdrop = h("div", { class: "modal-backdrop" }, box);
    backdrop.addEventListener("mousedown", (e) => {
      if (e.target === backdrop) close(false);
    });
    document.addEventListener("keydown", onKey, true);
    document.body.append(backdrop);
    ok.focus();
  });
}

export const isModalOpen = () => !!document.querySelector(".modal-backdrop");

let closeMenu = null;

/**
 * Menu do botão direito. `items`: { icon, label, hint, danger, action } ou "-" (separador).
 * Itens falsos (null/false) são ignorados, para facilitar itens condicionais.
 */
export function showMenu(x, y, items) {
  closeMenu?.();
  const list = items.filter(Boolean).filter((it, i, arr) => {
    if (it !== "-") return true;
    const prev = arr[i - 1];
    return i > 0 && i < arr.length - 1 && prev !== "-"; // sem separadores sobrando
  });
  const menu = h(
    "div",
    { class: "ctx-menu", role: "menu" },
    ...list.map((it) =>
      it === "-"
        ? h("div", { class: "ctx-sep" })
        : h(
            "button",
            {
              class: `ctx-item${it.danger ? " danger" : ""}`,
              onclick: () => {
                close();
                it.action();
              },
            },
            h("span", { class: "ctx-icon" }, it.icon || ""),
            h("span", { class: "ctx-label" }, it.label),
            it.hint && h("span", { class: "ctx-hint" }, it.hint),
          ),
    ),
  );
  const close = () => {
    menu.remove();
    window.removeEventListener("mousedown", outside, true);
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("blur", close);
    window.removeEventListener("resize", close);
    closeMenu = null;
  };
  const outside = (e) => {
    if (!menu.contains(e.target)) close();
  };
  const onKey = (e) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      close();
    }
  };
  document.body.append(menu);
  // Mantém o menu dentro da janela.
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(x, window.innerWidth - r.width - 6)}px`;
  menu.style.top = `${Math.min(y, window.innerHeight - r.height - 6)}px`;
  window.addEventListener("mousedown", outside, true);
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("blur", close);
  window.addEventListener("resize", close);
  closeMenu = close;
}

export function joinPath(dir, name) {
  return dir.replace(/[\\/]+$/, "") + "\\" + name;
}

/** Nome de arquivo pronto para colocar na mensagem (aspas se tiver espaço). */
export function quoteName(name) {
  return /\s/.test(name) ? `"${name}"` : name;
}

/** Último pedaço de um caminho: C:\Users\Ana\Receitas -> Receitas */
export function baseName(path) {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] || path;
}

export function parentDir(path) {
  const trimmed = path.replace(/[\\/]+$/, "");
  const idx = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  if (idx <= 0) return null;
  const parent = trimmed.slice(0, idx);
  return /^[A-Za-z]:$/.test(parent) ? parent + "\\" : parent;
}

/** Para comparar caminhos no Windows (sem diferenciar maiúsculas). */
export function samePath(a, b) {
  const norm = (p) => p.replace(/[\\/]+$/, "").replace(/\//g, "\\").toLowerCase();
  return norm(a) === norm(b);
}

/** `child` está dentro de `parent` (em qualquer nível)? */
export function isInside(child, parent) {
  const norm = (p) => p.replace(/[\\/]+$/, "").replace(/\//g, "\\").toLowerCase();
  return norm(child).startsWith(norm(parent) + "\\");
}

export function friendlyDate(ms) {
  const d = new Date(ms);
  const now = new Date();
  const time = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  const startOfDay = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOfDay(now) - startOfDay(d)) / 86400000);
  if (days === 0) return `hoje, ${time}`;
  if (days === 1) return `ontem, ${time}`;
  if (days < 7) return d.toLocaleDateString("pt-BR", { weekday: "long" });
  return d.toLocaleDateString("pt-BR", { day: "numeric", month: "short", year: days > 300 ? "numeric" : undefined });
}

const ICONS = [
  [/\.(pdf)$/i, "📕"],
  [/\.(docx?|odt|rtf)$/i, "📝"],
  [/\.(xlsx?|ods|csv)$/i, "📊"],
  [/\.(pptx?|odp)$/i, "📽️"],
  [/\.(png|jpe?g|gif|webp|bmp|svg|heic)$/i, "🖼️"],
  [/\.(mp4|mov|avi|mkv|webm)$/i, "🎬"],
  [/\.(mp3|wav|ogg|m4a|flac)$/i, "🎵"],
  [/\.(zip|rar|7z|tar|gz)$/i, "🗜️"],
  [/\.(txt|md)$/i, "📄"],
  [/\.(html?|css|js|ts|py|rs|json|java|c|cpp)$/i, "🧩"],
];

export function fileIcon(entry) {
  if (entry.isDir) return "📁";
  for (const [re, icon] of ICONS) if (re.test(entry.name)) return icon;
  return "📄";
}
