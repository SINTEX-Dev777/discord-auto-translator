# Discord Auto Translator (PT-BR ⇄ Inglês e outros idiomas)

Ferramenta de tradução automática para **Discord Web** (extensão de navegador) e **Discord Desktop instalado** (plugin BetterDiscord).

Você escreve em **PT-BR** → aperta `Enter` → ela traduz e envia em **Inglês** (ou no idioma configurado para aquele chat).  
Quando a outra pessoa manda em **Inglês** → ela traduz automaticamente para **PT-BR** direto na tela do chat.

## Estrutura do projeto

- `extension/` — Extensão Manifest V3 para **Discord Web** (Chrome, Edge, Brave, Opera).
- `betterdiscord-plugin/DiscordAutoTranslator.plugin.js` — Plugin para **Discord Desktop instalado** (via BetterDiscord).

---

## Como instalar no Discord Web (Chrome / Edge / Brave)

1. Abra o navegador e acesse:
   - Chrome: `chrome://extensions`
   - Edge: `edge://extensions`
   - Brave: `brave://extensions`
2. Ative o **Modo do desenvolvedor** (canto superior direito).
3. Clique em **Carregar sem compactação** (*Load unpacked*).
4. Selecione a pasta:
   `C:\Users\SnyX\.gemini\antigravity\scratch\discord-auto-translator\extension`
5. Abra ou recarregue (`F5`) o **Discord Web** (`https://discord.com/app`).
6. No canto superior direito do chat aparecerá o botão **Tradutor OFF**.

---

## Como instalar no Discord Desktop (app instalado)

1. Caso ainda não tenha, instale o **BetterDiscord** em https://betterdiscord.app.
2. Abra o Discord → **Configurações do Usuário** → **BetterDiscord** → **Plugins**.
3. Clique em **Abrir pasta de plugins**.
4. Copie o arquivo `betterdiscord-plugin/DiscordAutoTranslator.plugin.js` para dentro dessa pasta.
5. Volte para o Discord e ative a chave do plugin **DiscordAutoTranslator**.
6. O mesmo botão flutuante **Tradutor OFF** aparecerá no canto superior direito do chat.

> **Aviso sobre os Termos de Serviço:** modificações de cliente desktop (como BetterDiscord) não são oficialmente suportadas pelo Discord. A extensão de navegador para o Discord Web não modifica os arquivos do aplicativo.

---

## Como usar

1. Abra a DM ou canal onde você quer traduzir.
2. Clique no botão **Tradutor OFF** no canto superior direito (ou no ícone da extensão no navegador).
3. Marque **Ativar neste chat**.
   - **Meu idioma:** `PT-BR` (padrão)
   - **Idioma do contato:** `EN` (ou Espanhol, Francês, Alemão, Italiano, Japonês, Coreano, Chinês, Russo...)
   - **Exibir recebidas:** *Abaixo do original* (recomendado) ou *Substituir texto* (com botão "Ver original").
4. Pronto! As configurações são **salvas separadamente por conversa/canal**, então você pode deixar ligado na DM com seu amigo gringo e desligado nos servidores brasileiros.

### Atalhos e dicas

- **`Enter`**: traduz o que você escreveu e já envia no idioma do contato.
- **`Shift + Enter`**: quebra de linha normal (não envia).
- **`Alt + T`**: traduz o rascunho na caixa de texto **sem enviar**, para você revisar antes.
- **`//` ou `!raw ` no início**: envia aquela mensagem **sem traduzir** (ex: `//salve mano`).
- Mensagens que já estiverem no seu idioma, links puros, emojis isolados e blocos de código (` ``` `) são ignorados automaticamente.
- A tradução usa o endpoint público do Google Translate com fallback automático para MyMemory e cache em memória.
