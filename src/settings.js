// Tela de configurações: qual modelo e quanto esforço o Claude usa.
// A escolha vale para as conversas abertas pelo app (passada como
// --model / --effort); não mexe nas configurações globais do Claude Code.
import { h } from "./ui.js";

export const MODELS = [
  { id: "", name: "Automático", desc: "Usa o padrão do Claude Code. Bom para começar.", badge: "Recomendado" },
  { id: "opus", name: "Opus 5.5", desc: "Inteligente e equilibrado. Ótimo para quase tudo." },
  { id: "sonnet", name: "Sonnet 5.5", desc: "Mais rápido e gasta menos do limite do plano." },
  { id: "claude-haiku-5-5", name: "Haiku 5.5", desc: "O mais rápido, para tarefas simples." },
  { id: "fable", name: "Fable 5.2", desc: "O mais capaz, para tarefas difíceis. Gasta bem mais do limite e pode não estar no seu plano." },
];

export const EFFORTS = [
  { id: "", name: "Automático", desc: "Deixa o Claude Code decidir quanto pensar." },
  { id: "low", name: "Baixo", desc: "Respostas rápidas para coisas simples. Gasta pouco do limite." },
  { id: "medium", name: "Médio", desc: "Bom equilíbrio para o dia a dia." },
  { id: "high", name: "Alto", desc: "Pensa com mais cuidado. Bom para tarefas importantes." },
  { id: "xhigh", name: "Muito alto", desc: "Pensa bastante. Para tarefas difíceis; fica mais lento." },
  { id: "max", name: "Máximo", desc: "O máximo de capricho. Bem mais lento e gasta muito do limite." },
];

export function getConfig() {
  try {
    const saved = JSON.parse(localStorage.getItem("claudeConfig") || "{}");
    return {
      model: MODELS.some((m) => m.id === saved.model) ? saved.model : "",
      effort: EFFORTS.some((e) => e.id === saved.effort) ? saved.effort : "",
    };
  } catch {
    return { model: "", effort: "" };
  }
}

function setConfig(config) {
  localStorage.setItem("claudeConfig", JSON.stringify(config));
}

/** Argumentos extras para o `claude`, conforme a configuração. */
export function configFlags() {
  const { model, effort } = getConfig();
  const flags = [];
  if (model) flags.push("--model", model);
  if (effort) flags.push("--effort", effort);
  return flags;
}

/** Texto curto, ex.: "Opus 5.5 · esforço alto". Vazio se tudo automático. */
export function configLabel() {
  const { model, effort } = getConfig();
  const parts = [];
  if (model) parts.push(MODELS.find((m) => m.id === model).name);
  if (effort) parts.push(`esforço ${EFFORTS.find((e) => e.id === effort).name.toLowerCase()}`);
  return parts.join(" · ");
}

export function renderSettings(root) {
  const config = getConfig();

  const modelCards = MODELS.map((m) =>
    h(
      "button",
      {
        class: `choice${config.model === m.id ? " chosen" : ""}`,
        "aria-pressed": config.model === m.id ? "true" : "false",
        onclick: () => {
          setConfig({ ...getConfig(), model: m.id });
          renderSettings(root);
        },
      },
      h("div", { class: "choice-title" }, m.name, m.badge && h("span", { class: "badge" }, m.badge)),
      h("div", { class: "choice-desc" }, m.desc),
    ),
  );

  const effort = EFFORTS.find((e) => e.id === config.effort);
  const effortButtons = EFFORTS.map((e) =>
    h(
      "button",
      {
        class: `seg${config.effort === e.id ? " chosen" : ""}`,
        "aria-pressed": config.effort === e.id ? "true" : "false",
        onclick: () => {
          setConfig({ ...getConfig(), effort: e.id });
          renderSettings(root);
        },
      },
      e.name,
    ),
  );

  root.replaceChildren(
    h("h1", { class: "page-title" }, "⚙️ Configurações"),
    h("p", { class: "hint" }, "Vale para as próximas conversas abertas por aqui. As que já estão abertas continuam como estavam."),

    h("h3", {}, "Modelo"),
    h("p", { class: "hint" }, "É o \"cérebro\" que o Claude usa. Modelos maiores pensam melhor, mas são mais lentos e gastam mais do limite do plano."),
    h("div", { class: "choice-grid" }, ...modelCards),

    h("h3", {}, "Esforço"),
    h("p", { class: "hint" }, "Quanto o Claude pensa antes de responder."),
    h("div", { class: "segmented" }, ...effortButtons),
    h("p", { class: "effort-desc" }, effort.desc),
  );
}
