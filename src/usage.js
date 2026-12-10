// Tela "Uso": quanto o Claude foi usado, por dia, por pasta e por modelo.
// Os dados vêm das conversas salvas neste computador (usage_stats no Rust).
import { invoke } from "@tauri-apps/api/core";
import { h } from "./ui.js";

/** US$ por milhão de tokens: [entrada, saída, leitura de cache].
 *  Escrita de cache: 1,25× a entrada (5 min) ou 2× (1 hora). */
const PRICES = [
  ["claude-fable-5-2", 8, 40, 0.2],
  ["claude-fable-5-1", 10, 50, 1],
  ["claude-fable-5", 10, 50, 1],
  ["claude-opus-5-5", 4, 20, 0.2],
  ["claude-opus-5", 5, 25, 0.5],
  ["claude-opus-4", 5, 25, 0.5],
  ["claude-sonnet-5-5", 2, 10, 0.1],
  ["claude-sonnet-5", 2, 10, 0.2],
  ["claude-sonnet-4", 3, 15, 0.3],
  ["claude-haiku-5-5", 0.1, 0.5, 0.01],
  ["claude-haiku-4", 1, 5, 0.1],
];

function priceFor(model) {
  let best = null;
  for (const p of PRICES) if (model.startsWith(p[0]) && (!best || p[0].length > best[0].length)) best = p;
  return best;
}

const MODEL_NAMES = [
  [/fable-5-2/, "Fable 5.2"], [/fable-5-1/, "Fable 5.1"], [/fable-5/, "Fable 5"],
  [/opus-5-5/, "Opus 5.5"], [/opus-5/, "Opus 5"], [/opus-4-(\d)/, "Opus 4.$1"],
  [/sonnet-5-5/, "Sonnet 5.5"], [/sonnet-5/, "Sonnet 5"], [/sonnet-4-(\d)/, "Sonnet 4.$1"],
  [/haiku-5-5/, "Haiku 5.5"], [/haiku-4-(\d)/, "Haiku 4.$1"],
];
function modelName(id) {
  for (const [re, name] of MODEL_NAMES) {
    const m = id.match(re);
    if (m) return name.replace("$1", m[1] ?? "");
  }
  return id;
}

const compact = new Intl.NumberFormat("pt-BR", { notation: "compact", maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat("pt-BR");
const usd = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "USD" });
const DAY = 86400000;

function startOfDay(t) {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Junta as respostas por dia, pasta e modelo. */
function summarize(data, days) {
  const first = new Date(startOfDay(Date.now()));
  first.setDate(first.getDate() - (days - 1));
  const start = first.getTime();
  const buckets = Array.from({ length: days }, (_, i) => {
    const d = new Date(start);
    d.setDate(d.getDate() + i);
    return { date: d, tokens: 0, responses: 0, cost: 0 };
  });
  const byFolder = new Map();
  const byModel = new Map();
  const sessions = new Set();
  let unpriced = false;
  const total = { tokens: 0, responses: 0, cost: 0 };

  for (const [ts, mi, fi, si, input, output, read, write5, write1h] of data.rows) {
    const i = Math.round((startOfDay(ts) - start) / DAY);
    if (i < 0 || i >= days) continue;
    const model = data.models[mi];
    const p = priceFor(model);
    if (!p) unpriced = true;
    const tokens = input + output + read + write5 + write1h;
    const cost = p ? (input * p[1] + output * p[2] + read * p[3] + write5 * p[1] * 1.25 + write1h * p[1] * 2) / 1e6 : 0;
    for (const target of [buckets[i], total]) {
      target.tokens += tokens;
      target.responses += 1;
      target.cost += cost;
    }
    for (const [map, key] of [[byFolder, data.folders[fi]], [byModel, modelName(model)]]) {
      const t = map.get(key) ?? { tokens: 0, responses: 0, cost: 0 };
      t.tokens += tokens;
      t.responses += 1;
      t.cost += cost;
      map.set(key, t);
    }
    sessions.add(si);
  }
  return { buckets, byFolder, byModel, total, conversations: sessions.size, unpriced };
}

export function createUsageView(root, { folderLabel }) {
  let days = Number(localStorage.getItem("usageDays")) || 30;
  let summary = null;
  let loading = false;
  let resizeObserver = null;

  async function load() {
    if (loading) return;
    loading = true;
    renderShell(h("div", { class: "usage-loading" }, "Calculando seu uso…"));
    try {
      const first = new Date(startOfDay(Date.now()));
      first.setDate(first.getDate() - 89); // sempre carrega 90 dias; o período só filtra
      const data = await invoke("usage_stats", { sinceMs: first.getTime() });
      summary = (d) => summarize(data, d);
      draw();
    } catch (err) {
      renderShell(h("div", { class: "usage-loading" }, `Não consegui ler o uso: ${err}`));
    } finally {
      loading = false;
    }
  }

  function renderShell(body) {
    const periods = [7, 30, 90].map((d) =>
      h(
        "button",
        {
          class: `seg${d === days ? " chosen" : ""}`,
          onclick: () => {
            days = d;
            localStorage.setItem("usageDays", String(d));
            summary ? draw() : load();
          },
        },
        `${d} dias`,
      ),
    );
    root.replaceChildren(
      h(
        "div",
        { class: "usage-header" },
        h("h1", { class: "page-title" }, "📊 Seu uso do Claude"),
        h("div", { class: "segmented" }, ...periods),
        h("button", { class: "secondary", title: "Calcular de novo", onclick: load }, "🔄 Atualizar"),
      ),
      h("p", { class: "hint" }, "Calculado a partir das conversas salvas neste computador."),
      body,
    );
  }

  function draw() {
    const s = summary(days);
    if (!s.total.responses) {
      renderShell(h("div", { class: "usage-loading" }, `Nenhum uso nos últimos ${days} dias.`));
      return;
    }
    const tiles = h(
      "div",
      { class: "tiles" },
      tile("Conversas", whole.format(s.conversations)),
      tile("Respostas do Claude", whole.format(s.total.responses)),
      tile("Tokens processados", compact.format(s.total.tokens), "Pedacinhos de texto lidos e escritos pelo Claude"),
      tile("Custo estimado", usd.format(s.total.cost), "Se fosse cobrado pela API. No plano Pro/Max você não paga isso por uso."),
    );

    const chartHost = h("div", { class: "chart-host" });
    const daily = h(
      "section",
      { class: "card" },
      h("h3", {}, `Tokens por dia — últimos ${days} dias`),
      chartHost,
      h(
        "details",
        { class: "table-view" },
        h("summary", {}, "Ver os números em tabela"),
        dayTable(s.buckets),
      ),
    );

    const folders = [...s.byFolder.entries()]
      .sort((a, b) => b[1].tokens - a[1].tokens)
      .map(([path, v]) => ({ label: path ? folderLabel(path) : "(sem pasta)", title: path, ...v }));
    const models = [...s.byModel.entries()]
      .sort((a, b) => b[1].tokens - a[1].tokens)
      .map(([name, v]) => ({ label: name, title: name, ...v }));

    const breakdown = h(
      "div",
      { class: "card-row" },
      h("section", { class: "card" }, h("h3", {}, "Por pasta"), hbars(topN(folders, 6, "Outras pastas"))),
      h("section", { class: "card" }, h("h3", {}, "Por modelo"), hbars(models)),
    );

    const limits = h(
      "section",
      { class: "card limits" },
      h("h3", {}, "Limite do plano"),
      h(
        "p",
        {},
        "Quanto ainda resta do limite do seu plano fica guardado na sua conta, não neste computador. ",
        "Para ver, abra uma conversa e clique no botão ",
        h("b", {}, "📊 Limite do plano"),
        " lá em cima.",
      ),
      s.unpriced && h("p", { class: "hint" }, "Alguns modelos não têm preço conhecido e ficaram fora do custo estimado."),
    );

    renderShell(h("div", { class: "usage-body" }, tiles, daily, breakdown, limits));
    resizeObserver?.disconnect();
    resizeObserver = new ResizeObserver(() => drawDaily(chartHost, s.buckets));
    resizeObserver.observe(chartHost);
  }

  return { show: () => (summary ? draw() : load()), reload: load };
}

function tile(label, value, title) {
  return h("div", { class: "tile", title }, h("div", { class: "tile-label" }, label), h("div", { class: "tile-value" }, value));
}

function topN(rows, n, otherLabel) {
  if (rows.length <= n) return rows;
  const rest = rows.slice(n - 1).reduce(
    (acc, r) => ({ ...acc, tokens: acc.tokens + r.tokens, responses: acc.responses + r.responses, cost: acc.cost + r.cost }),
    { label: otherLabel, title: `${rows.length - n + 1} pastas`, tokens: 0, responses: 0, cost: 0 },
  );
  return [...rows.slice(0, n - 1), rest];
}

/** Barras horizontais: rótulo · barra · valor na ponta. */
function hbars(rows) {
  const max = Math.max(...rows.map((r) => r.tokens), 1);
  return h(
    "div",
    { class: "hbars" },
    ...rows.map((r) =>
      h(
        "div",
        {
          class: "hbar-row",
          title: `${r.title}\n${whole.format(r.tokens)} tokens · ${whole.format(r.responses)} respostas · ${usd.format(r.cost)}`,
        },
        h("div", { class: "hbar-label" }, r.label),
        h(
          "div",
          { class: "hbar-track" },
          h("div", { class: "hbar", style: `width:${Math.max(0.5, (r.tokens / max) * 100)}%` }),
          h("span", { class: "hbar-value" }, compact.format(r.tokens)),
        ),
      ),
    ),
  );
}

function dayTable(buckets) {
  return h(
    "table",
    {},
    h("thead", {}, h("tr", {}, h("th", {}, "Dia"), h("th", {}, "Tokens"), h("th", {}, "Respostas"), h("th", {}, "Custo estimado"))),
    h(
      "tbody",
      {},
      ...buckets
        .filter((b) => b.responses)
        .reverse()
        .map((b) =>
          h(
            "tr",
            {},
            h("td", {}, b.date.toLocaleDateString("pt-BR", { weekday: "short", day: "numeric", month: "short" })),
            h("td", {}, whole.format(b.tokens)),
            h("td", {}, whole.format(b.responses)),
            h("td", {}, usd.format(b.cost)),
          ),
        ),
    ),
  );
}

/** Escala "redonda" para o eixo: 1, 2 ou 5 × 10^n por divisão. */
function niceStep(max, ticks) {
  const raw = max / ticks || 1;
  const mag = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw);
}

const SVG = "http://www.w3.org/2000/svg";
function svg(tag, attrs = {}) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

/** Colunas por dia, com dica ao passar o mouse. */
function drawDaily(host, buckets) {
  const width = host.clientWidth;
  if (!width) return;
  const height = 240;
  const pad = { l: 52, r: 8, t: 12, b: 28 };
  const plotW = width - pad.l - pad.r;
  const plotH = height - pad.t - pad.b;
  const ticks = 4;
  const step = niceStep(Math.max(...buckets.map((b) => b.tokens)), ticks);
  const top = step * ticks;
  const n = buckets.length;
  const slot = plotW / n;
  const barW = Math.max(2, Math.min(24, slot - 2));
  const y = (v) => pad.t + plotH - (v / top) * plotH;

  const root = svg("svg", { width, height, class: "chart", role: "img" });
  for (let i = 0; i <= ticks; i++) {
    const v = step * i;
    root.append(svg("line", { x1: pad.l, x2: width - pad.r, y1: y(v), y2: y(v), class: i ? "grid" : "axis" }));
    const label = svg("text", { x: pad.l - 8, y: y(v) + 4, "text-anchor": "end", class: "tick" });
    label.textContent = compact.format(v);
    root.append(label);
  }

  const every = n <= 7 ? 1 : n <= 31 ? 7 : 15;
  buckets.forEach((b, i) => {
    const cx = pad.l + slot * i + slot / 2;
    if (b.tokens > 0) {
      const x = cx - barW / 2;
      const yTop = y(b.tokens);
      const hgt = pad.t + plotH - yTop;
      const r = Math.min(4, barW / 2, hgt);
      root.append(
        svg("path", {
          class: "bar",
          "data-i": i,
          d: `M${x},${yTop + hgt} V${yTop + r} Q${x},${yTop} ${x + r},${yTop} H${x + barW - r} Q${x + barW},${yTop} ${x + barW},${yTop + r} V${yTop + hgt} Z`,
        }),
      );
    }
    if ((n - 1 - i) % every === 0) {
      const t = svg("text", { x: cx, y: height - 8, "text-anchor": "middle", class: "tick" });
      t.textContent = b.date.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
      root.append(t);
    }
  });

  // Dica ao passar o mouse (a área de cada dia inteiro é o alvo, maior que a barra).
  const tip = h("div", { class: "chart-tip", hidden: true });
  const hover = svg("rect", { class: "hover-band", y: pad.t, height: plotH, width: slot, x: 0, visibility: "hidden" });
  root.insertBefore(hover, root.firstChild);
  root.addEventListener("mousemove", (e) => {
    const rect = root.getBoundingClientRect();
    const i = Math.floor((e.clientX - rect.left - pad.l) / slot);
    const b = buckets[i];
    if (!b) return leave();
    hover.setAttribute("x", pad.l + slot * i);
    hover.setAttribute("visibility", "visible");
    tip.replaceChildren(
      h("b", {}, b.date.toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" })),
      h("div", {}, b.responses ? `${whole.format(b.tokens)} tokens` : "Nenhum uso"),
      b.responses ? h("div", {}, `${whole.format(b.responses)} respostas · ${usd.format(b.cost)}`) : null,
    );
    tip.hidden = false;
    const left = Math.min(e.clientX - rect.left + 14, width - tip.offsetWidth - 4);
    tip.style.left = `${Math.max(0, left)}px`;
    tip.style.top = `${Math.max(0, e.clientY - rect.top - tip.offsetHeight - 10)}px`;
  });
  const leave = () => {
    tip.hidden = true;
    hover.setAttribute("visibility", "hidden");
  };
  root.addEventListener("mouseleave", leave);

  host.replaceChildren(root, tip);
}

