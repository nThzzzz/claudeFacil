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
