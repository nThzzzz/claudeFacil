# ✳ Claude Fácil

Um jeito simples, **por cliques**, de usar o [Claude Code](https://docs.claude.com/claude-code), feito para quem não está acostumado com o terminal.

- 📁 **Pastas na lateral**: suas pastas e as pastas onde você já conversou com o Claude.
- 💬 **Conversas recentes**: clique numa conversa antiga para continuar de onde parou.
- ▶ **Iniciar Claude Code**: escolha a pasta e clique em um botão. Não precisa digitar nenhum comando.
- 🗂️ **Gerenciador de arquivos** (botão direito, como no Windows Explorer): nova pasta, renomear, recortar/copiar/colar, mover para…, copiar para…, mostrar no Explorador e apagar (vai para a **Lixeira**, dá para recuperar). Atalhos: Delete, F2, Ctrl+X/C/V/A, Ctrl+Shift+N, Enter, Backspace.
- 🖱️ **Arrastar dentro do app**: solte um arquivo em cima de uma pasta (na grade, na barra lateral ou no ⬆) para movê-lo; segurando **Ctrl**, copia.
- 📥 **Arrastar e soltar**: arraste um arquivo de outra pasta para cima da janela e ele é copiado para a pasta escolhida. Se uma conversa estiver aberta, o nome do arquivo já entra na mensagem.
- 🔘 **Botões grandes**: ✔ Confirmar, ▲▼ para escolher opções, ■ Parar, 📎 Anexar arquivo, 🧹 Nova conversa, A−/A+ para o tamanho da letra.
- ⚙️ **Configurações**: escolha o modelo (Automático, Opus, Sonnet, Haiku, Fable) e o esforço (de Baixo a Máximo). Vale para as conversas abertas pelo app (`--model` / `--effort`), sem mexer nas configurações globais do Claude Code.
- 📊 **Uso**: gráficos de tokens por dia (7/30/90 dias), por pasta e por modelo, com custo estimado equivalente na API, calculados a partir das conversas salvas no PC. O botão **📊 Limite do plano** numa conversa mostra o limite do plano (`/usage`).
- ✍️ **Caixa de mensagem**: escreva com calma, use acentos, aperte Enter para enviar.

O Claude Code continua rodando de verdade dentro do app (num terminal embutido). O app só deixa as ações mais fáceis de achar.

## Para quem vai usar

1. Instale o Claude Code. Abra o **PowerShell**, cole o comando abaixo e aperte Enter:
   ```powershell
   irm https://claude.ai/install.ps1 | iex
   ```
   Depois rode `claude` uma vez para fazer o login.
2. Dê dois cliques no instalador `Claude Facil_x.y.z_x64-setup.exe` (veja abaixo como gerar). Ele instala só para o usuário atual, sem pedir senha de administrador.
3. Abra o **Claude Fácil** pelo menu Iniciar.

## Como funciona por dentro

| Parte | Tecnologia | Por quê |
|---|---|---|
| Janela | [Tauri 2](https://tauri.app) (Rust + WebView2) | Executável de ~5–10 MB que usa pouca memória. O WebView2 já vem no Windows 10/11. |
| Terminal | [xterm.js](https://xtermjs.org) + [portable-pty](https://crates.io/crates/portable-pty) (ConPTY) | O mesmo terminal do VS Code, rodando o `claude` de verdade. |
| Conversas | Leitura de `~/.claude/projects/*/*.jsonl` | É onde o Claude Code salva o histórico. Retomamos com `claude --resume <id>`. |

```
src/                 interface (HTML/CSS/JS, sem framework)
  main.js            barra lateral, tela da pasta, abas, arrastar do Explorer
  filemanager.js     seleção, menu do botão direito, arrastar para mover, atalhos
  settings.js        modelo e esforço
  usage.js           tela de uso com gráficos SVG
  terminal.js        aba de conversa: xterm.js + botões + caixa de mensagem
  ui.js              utilitários
src-tauri/src/
  sessions.rs        lê as conversas salvas do Claude Code
  files.rs           listar, criar, copiar, mover, renomear, Lixeira, Explorador
  usage.rs           soma os tokens gravados nas conversas
  pty.rs             roda o `claude` num pseudo-terminal e repassa a saída
```

## Desenvolvendo

Pré-requisitos (Windows): [Rust](https://rustup.rs), [Node.js](https://nodejs.org) 20+ e o *Visual Studio Build Tools* com "Desenvolvimento para desktop com C++".

```bash
npm install
npm run tauri dev      # abre o app em modo de desenvolvimento
npm run tauri build    # gera o instalador em src-tauri/target/release/bundle/nsis/
```

### Gerar o instalador

Tudo é feito localmente, sem servidor:

```bash
npm run tauri build
```

O instalador fica em `src-tauri/target/release/bundle/nsis/Claude Facil_<versão>_x64-setup.exe` (~1,3 MB).
Para uma versão nova, mude o número em `src-tauri/tauri.conf.json` e no `package.json` antes de gerar.

## Ideias para depois

- Lista de "pedidos prontos" (ex.: "Resuma este PDF", "Organize esta pasta") em botões.
- Mostrar quanto do limite de uso já foi gasto.
- Renomear conversas pelo app.
- Versão para macOS/Linux (o código já é quase todo multiplataforma).
