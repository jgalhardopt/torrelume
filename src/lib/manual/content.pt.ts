/**
 * The manual in European Portuguese (AO90, "tu"). Same sections, blocks, code and links as
 * `content.en.ts`, in the same order (`content.test.ts` compares them); change both together.
 * See `types.ts` for the text conventions.
 */
import "server-only";

import { SAMPLES } from "./samples";
import { systemMap } from "./system-map";
import type { Manual } from "./types";

const MAP = systemMap({
  title: "O {app} e tudo o que se liga a ele",
  zones: {
    people: "Tu e os convidados",
    mail: "Correio",
    automation: "Automação",
    install: "Instalação",
    agents: "Agentes",
    gateway: "Modelos",
    watch: "Assistente e alertas",
  },
  nodes: {
    guests: { label: "Convidados", sub: ["um link, sem conta"] },
    you: { label: "Tu", sub: ["browser, ou a app", "no telemóvel"] },
    mail: { label: "Contas de correio", sub: ["IMAP e SMTP"] },
    automation: {
      label: "n8n, scripts, cron",
      sub: ["criam tarefas e correm", "trabalhos agendados"],
    },
    app: { label: "{app}", sub: ["páginas, API de agente", "e servidor MCP"] },
    supabase: { label: "Supabase", sub: ["dados, entrada, anexos", "e tempo real"] },
    agents: { label: "Agentes", sub: ["por MCP ou pela API,", "cada um com uma chave"] },
    atlas: { label: "Atlas", sub: ["assistente no teu", "servidor Hermes"] },
    sentinel: { label: "Sentinela", sub: ["vigia a cada minuto,", "pausa, nunca autoriza"] },
    gateway: { label: "Gateway LLM", sub: ["modelos com orçamento", "por mandato"] },
    telegram: { label: "Telegram", sub: ["alertas, lembretes", "e respostas rápidas"] },
  },
  edges: {
    "you-app":
      "Trabalhas no browser, ou na app instalada no telemóvel. Só entra uma conta de administrador, com um código enviado por email.",
    "guests-app": "Um convidado abre um link e vê só o que esse link cobre.",
    "app-supabase":
      "Tudo fica guardado no teu projeto Supabase, na nuvem ou no teu servidor. As mudanças chegam às páginas abertas em tempo real.",
    "agents-app":
      "Os agentes leem e escrevem tarefas com uma chave. Uma chave de mandato só funciona nos projetos e nas capacidades que escolheste.",
    "automation-app":
      "Outros sistemas criam e atualizam tarefas pelo webhook. Um agendador chama os trabalhos a horas certas.",
    "app-mail": "O Correio lê e envia pelas contas que adicionares.",
    "atlas-app":
      "O Atlas lê tarefas e age a teu pedido, com as chaves dele. A app envia-lhe os alertas.",
    "atlas-telegram": "Falas com o Atlas numa conversa do Telegram.",
    "app-gateway":
      "A app cria a chave do gateway de cada mandato de API, define-lhe o orçamento e desliga-a quando pausas.",
    "agents-gateway":
      "Um agente com mandato de API pede os modelos ao gateway. Modelos fora do mandato, ou acima do orçamento, são recusados.",
    "sentinel-supabase":
      "A Sentinela compara o gasto e a atividade com os mandatos. Pode pausar um mandato; só tu o podes retomar.",
    "sentinel-telegram":
      "Envia os alertas críticos na hora, no máximo 6 mensagens por dia, e por email se o Telegram falhar.",
    "telegram-you": "Os alertas e os lembretes chegam ao telemóvel, e podes responder logo ali.",
  },
  note: "As setas tracejadas são integrações opcionais. A app funciona sem elas; [Integrações opcionais](#integrations) diz como ligar cada uma.",
});

export const MANUAL: Manual = {
  title: "Manual",
  subtitle: "Como funciona o {app}, da primeira entrada aos agentes que trabalham para ti",
  sections: [
    /* ---------------------------------------------------------------- overview */
    {
      id: "overview",
      label: "Visão geral",
      title: "O que é o {app}",
      intro:
        "Uma sala de controlo para uma só pessoa: projetos num canvas, tarefas, agentes de IA e convidados sem conta.",
      blocks: [
        {
          kind: "text",
          text: "Cada **projeto** é uma nuvem no canvas. As **tarefas** vivem dentro dos projetos e aparecem também todas juntas na `Lista`. Agentes de IA e outros sistemas podem criar, atualizar e concluir tarefas por uma API. Quando um agente precisa de uma decisão, interrompe o trabalho e pergunta-te. A instalação tem um só administrador; as outras pessoas só recebem links para o que partilhares.",
        },
        {
          kind: "cards",
          items: [
            {
              title: "Projetos e tarefas",
              badge: "base",
              text: "O canvas, a lista, as notas, os relatórios e as fases. Esta parte só precisa da app e do projeto Supabase.",
            },
            {
              title: "Agentes",
              badge: "API e MCP",
              text: "Qualquer agente que fale MCP ou HTTP pode trabalhar nas tuas tarefas. Cada um recebe uma chave com os limites que definires.",
            },
            {
              title: "Convidados",
              badge: "link",
              text: "Pessoas sem conta abrem um link. Veem um projeto ou algumas tarefas, e mais nada.",
            },
            {
              title: "Correio, agenda e contactos",
              badge: "opcional",
              text: "As tuas contas de correio, a tua agenda e as pessoas por trás de cada projeto, ao lado do trabalho.",
            },
            {
              title: "Atlas",
              badge: "opcional",
              text: "Um assistente que corre no teu servidor Hermes. Lê as tarefas urgentes, avisa-te e age quando lhe pedes.",
            },
          ],
        },
        {
          kind: "legend",
          items: [
            { tone: "teal", name: "Turquesa", text: "saudável, a andar ou concluído." },
            {
              tone: "orange",
              name: "Laranja",
              text: "um agente está a trabalhar, ou algo vai precisar de atenção em breve.",
            },
            {
              tone: "terracotta",
              name: "Terracota",
              text: "urgente, bloqueado ou destrutivo. As marcas `HITL` e os botões de eliminar usam esta cor.",
            },
            {
              tone: "muted",
              name: "Neutro",
              text: "sem trabalho à espera e sem nada a assinalar.",
            },
          ],
        },
        {
          kind: "callout",
          tone: "terracotta",
          title: "O que significa HITL",
          text: "Human in the loop: um agente parou e espera por **uma decisão tua**. A tarefa ganha a marca `HITL`, o pedido aparece nas [Aprovações](/approvals) e a nuvem do projeto pulsa. O agente pode continuar assim que responderes.",
        },
      ],
      help: [
        {
          kind: "text",
          text: "Os **projetos** são nuvens no canvas, com as **tarefas** lá dentro. A `Lista` mostra todas as tarefas. Os agentes trabalham por uma API e os convidados recebem links, sem conta.",
        },
        {
          kind: "legend",
          items: [
            { tone: "teal", name: "Turquesa", text: "saudável, a andar ou concluído." },
            { tone: "orange", name: "Laranja", text: "um agente está a trabalhar." },
            { tone: "terracotta", name: "Terracota", text: "urgente, bloqueado ou destrutivo." },
            { tone: "muted", name: "Neutro", text: "nada a assinalar." },
          ],
        },
        {
          kind: "bullets",
          items: [
            "**HITL** quer dizer que um agente parou e espera por uma decisão tua. Responde nas [Aprovações](/approvals).",
          ],
        },
      ],
    },

    /* --------------------------------------------------------------------- map */
    {
      id: "map",
      label: "Como se liga",
      title: "Como tudo se liga",
      intro: "As peças de uma instalação, e quem fala com quem.",
      blocks: [
        MAP,
        {
          kind: "flow",
          title: "Um trabalho, do princípio ao fim",
          steps: [
            {
              label: "Pedes",
              text: "Crias uma tarefa e atribuis-lhe um responsável, ou entrega-la a um agente.",
            },
            {
              label: "O agente trabalha",
              text: "Lê o contexto do projeto, muda o estado da tarefa e junta comentários.",
            },
            {
              label: "Pergunta",
              text: "Se precisar de uma decisão, faz um pedido de aprovação e fica à espera.",
            },
            { label: "Decides", text: "Aprovas, rejeitas ou respondes nas Aprovações." },
            {
              label: "Termina",
              text: "O resultado fica na tarefa e os relatórios longos ficam no projeto.",
            },
          ],
        },
        {
          kind: "table",
          head: ["Credencial", "Quem a tem", "O que abre", "Como a cortas"],
          rows: [
            [
              "A tua sessão",
              "tu, no browser",
              "toda a app, durante 7 dias",
              "Volta a `Entrar` quando acabar",
            ],
            [
              "Chave global (`gsk_…`)",
              "um sistema ou assistente em que confias",
              "todos os projetos, dentro dos âmbitos dela",
              "`Revogar chave` nas Definições",
            ],
            [
              "Chave de mandato (`gsk_…`)",
              "um agente",
              "o MCP, nos projetos e capacidades do mandato",
              "`Pausar`, `Nova chave` ou `Revogar` na Sentinela",
            ],
            [
              "Link de convidado",
              "quem tiver o endereço",
              "um projeto ou algumas tarefas",
              "`Revogar` na janela de partilha",
            ],
          ],
        },
      ],
      help: [
        MAP,
        {
          kind: "bullets",
          items: [
            "A base é a app e o projeto Supabase. As setas tracejadas são opcionais.",
            "Cada agente tem a sua chave. `Parar tudo`, na [Sentinela](/sentinela), suspende-as todas de uma vez.",
          ],
        },
      ],
    },

    /* ------------------------------------------------------------------- start */
    {
      id: "start",
      label: "Primeiros passos",
      title: "Primeiros passos numa instalação nova",
      intro:
        "De uma base de dados vazia ao primeiro projeto. A instalação em si está em `docs/self-hosting.md`.",
      blocks: [
        {
          kind: "steps",
          items: [
            {
              title: "Entrar",
              text: "Abre `/login`, escreve o teu email e carrega em `Enviar código`. Escreve o código que veio no email e carrega em `Entrar`. Não há palavras-passe, e só o endereço em `ADMIN_EMAIL` recebe um código. A sessão dura 7 dias.",
            },
            {
              title: "Passar a administrador",
              text: "Se a app responder `Sem acesso`, a tua conta ainda não tem o papel de administrador. Corre `npm run setup` no servidor e volta a entrar. Podes corrê-lo mais do que uma vez sem problema.",
            },
            {
              title: "Confirmar a língua e o fuso horário",
              text: "As definições do servidor `APP_LOCALE` (`en` ou `pt`) e `APP_TIMEZONE` (por exemplo `Europe/Paris`) valem para toda a instalação. `APP_NAME` e `OWNER_NAME` definem os nomes que a app mostra. Reinicia a app depois de uma mudança.",
            },
            {
              title: "Criar um projeto",
              text: "Escolhe `Novo` e depois `Novo projeto`. Aparece como uma nuvem no canvas. Clica nela para abrir o painel.",
            },
            {
              title: "Escrever o contexto",
              text: "Preenche `Contexto` e `Objetivos`. Os agentes leem-nos antes de começar, por isso diz o que é o projeto e quando está pronto.",
            },
            {
              title: "Adicionar tarefas",
              text: "Carrega em `Adicionar tarefas` e escreve uma por linha. Atribui-as a ti ou deixa-as sem responsável.",
            },
            {
              title: "Ligar um agente, quando quiseres",
              text: "Cria um mandato na [Sentinela](/sentinela), copia a chave e segue [Ligar por MCP](#mcp).",
            },
          ],
        },
        {
          kind: "callout",
          tone: "muted",
          title: "Pública ou privada",
          text: "A app pode correr num endereço público com HTTPS, ou só dentro de uma VPN ou rede privada. Funciona da mesma maneira, mas os convidados e os agentes têm de conseguir chegar ao endereço `{site}`.",
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "Entra em `/login`: `Enviar código`, e depois escreve o código do email. A sessão dura 7 dias.",
            "`Novo` e depois `Novo projeto` cria a primeira nuvem. Clica nela, preenche `Contexto` e `Objetivos` e carrega em `Adicionar tarefas`.",
            "A língua, o fuso horário e os nomes vêm do servidor: `APP_LOCALE`, `APP_TIMEZONE`, `APP_NAME` e `OWNER_NAME`.",
            "Para ligar um agente, cria um mandato na [Sentinela](/sentinela) e segue [Ligar por MCP](#mcp).",
          ],
        },
      ],
    },

    /* ------------------------------------------------------------ integrations */
    {
      id: "integrations",
      label: "Integrações",
      title: "Integrações opcionais",
      intro:
        "Cada uma está desligada até a configurares. Os passos estão em `docs/self-hosting.md`.",
      blocks: [
        {
          kind: "table",
          head: ["Integração", "O que acrescenta", "O que a liga"],
          rows: [
            ["Links de convidado", "Partilhar sem criar contas", "`SHARE_TOKEN_PEPPER`"],
            [
              "Trabalhos agendados",
              "Envio agendado, regras e resumo do correio, lembretes, arquivo noturno",
              "`CRON_SECRET`, e um agendador que chame `/api/cron/…`",
            ],
            [
              "Triagem das tarefas urgentes",
              "Um modelo lê as tarefas urgentes e bloqueadas e decide se te deve avisar",
              "`SUPABASE_WEBHOOK_SECRET` e uma destas: `GEMINI_API_KEY`, `DEEPSEEK_API_KEY`, `OPENROUTER_API_KEY`, `QWEN_API_KEY`",
            ],
            [
              "Telegram",
              "Alertas e lembretes da agenda no telemóvel",
              "`TELEGRAM_BOT_TOKEN` e `TELEGRAM_ADMIN_CHAT_ID`",
            ],
            [
              "Delegar no Hermes",
              "O botão `Delegar` entrega uma tarefa a um agente Hermes",
              "`HERMES_WEBHOOK_BASE_URL` e `HERMES_WEBHOOK_SECRET_KANBAN`",
            ],
            [
              "Conversa com o Atlas",
              "A página [Atlas](/atlas)",
              "`ATLAS_API_URL` e `ATLAS_API_KEY`",
            ],
            ["Chamadas de voz", "`Ligar ao Atlas`", "`GEMINI_VOICE_API_KEY`"],
            ["Correio", "A página [Correio](/correio)", "nada: adiciona uma conta na página"],
            [
              "Convites da agenda",
              "Cada evento segue também por email para o teu calendário",
              "`CALENDAR_SMTP_HOST` e as outras definições `CALENDAR_…`",
            ],
            [
              "Gateway LLM",
              "Chaves de modelos com orçamento por mandato",
              "`LLM_ADMIN_URL`, `LLM_ADMIN_USER` e `LLM_ADMIN_PASSWORD`",
            ],
            [
              "Processo da Sentinela",
              "Pausas automáticas e alertas críticos",
              "um processo à parte, com `SENTINEL_TELEGRAM_BOT_TOKEN` para o bot dele",
            ],
            [
              "Alertas de erro",
              "Os erros do servidor seguem para um webhook do n8n",
              "`N8N_ERROR_WEBHOOK_URL` e `N8N_ERROR_WEBHOOK_SECRET`",
            ],
          ],
        },
        {
          kind: "callout",
          tone: "orange",
          title: "A app não tem relógio próprio",
          text: "Os trabalhos agendados têm de ser chamados de fora, por exemplo por um contentor de cron, pelos temporizadores do sistema ou pelo n8n. Sem isso, uma mensagem agendada fica agendada e nenhum lembrete sai.",
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "Os projetos, as tarefas, o canvas e a API de agente não precisam de nenhuma integração.",
            "Os links de convidado precisam de `SHARE_TOKEN_PEPPER`. Os trabalhos agendados precisam de `CRON_SECRET` e de um agendador fora da app.",
            "A triagem precisa da chave de um modelo, o Telegram precisa de um bot e o Atlas precisa de um servidor Hermes.",
            "A lista completa está em [Integrações opcionais](#integrations). Os passos estão em `docs/self-hosting.md`.",
          ],
        },
      ],
    },

    /* -------------------------------------------------------------- navigation */
    {
      id: "navigation",
      label: "Orientar-te",
      title: "Orientar-te na app",
      intro: "Uma barra, uma caixa de pesquisa e duas teclas para fixar.",
      blocks: [
        {
          kind: "bullets",
          items: [
            "**A barra** agrupa as páginas: `Trabalho`, `À espera de ti`, `Comunicação`, `Supervisão` e `Sistema`. As que não cabem ficam em `Mais`.",
            "**Há dois números** na barra. O que está ao lado de `Aprovações` conta os pedidos por decidir. O que está ao lado de `Triagem` conta as tarefas sem projeto.",
            "**O menu Novo** cria coisas. `Nova tarefa` e `Novo projeto` estão em todas as páginas; uma tarefa nova vai para a Triagem. `Novo quadro` e `Nova região` aparecem no canvas, no computador.",
            "**A paleta** abre com `⌘K` ou `Ctrl+K`. Escreve parte de um nome para saltar para uma página ou um projeto. No canvas e na lista também encontra tarefas, quadros e etiquetas. A última linha pesquisa em tudo.",
            "**A ajuda** abre com `?`. Tem a versão curta de cada secção deste manual.",
          ],
        },
        {
          kind: "table",
          head: ["Página", "Para que serve"],
          rows: [
            [
              "[Sala de controlo](/sala)",
              "Onde entras: o dia de hoje, o que espera por ti, as tuas tarefas e a atividade recente",
            ],
            ["[Canvas](/?view=canvas)", "Os projetos como nuvens ligadas"],
            ["[Lista](/?view=list)", "Todas as tarefas, com filtros e ações em massa"],
            ["[Aprovações](/approvals)", "Os pedidos que esperam por uma decisão tua"],
            ["[Atlas](/atlas)", "Conversa e chamadas de voz com o assistente (opcional)"],
            [
              "[Correio](/correio)",
              "As tuas contas de correio numa só caixa de entrada (opcional)",
            ],
            ["[Agenda](/calendario)", "Eventos, lembretes e convites"],
            ["[Contactos](/contactos)", "Pessoas e organizações, e o que se falou"],
            ["[Atividade](/activity)", "O que mudou no quadro, do mais recente para o mais antigo"],
            ["[Analítica](/analytics)", "Totais, tempo de ciclo e carga de trabalho"],
            ["[Sentinela](/sentinela)", "Mandatos, gasto, eventos e `Parar tudo`"],
            ["[Pesquisa](/search)", "Projetos, tarefas, notas, quadros e etiquetas"],
            [
              "[Definições](/settings)",
              "Agentes, chaves de API, modelos de triagem, resumo do correio, etiquetas e quadros",
            ],
          ],
        },
        {
          kind: "callout",
          tone: "teal",
          title: "Guardar uma cópia",
          text: "`Imprimir ou guardar em PDF`, no topo desta página, abre a janela de impressão do browser. A página está preparada para papel.",
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "A barra agrupa as páginas por tema. O que não cabe fica em `Mais`.",
            "`⌘K` ou `Ctrl+K` abre a paleta: escreve parte de um nome e salta para lá.",
            "O menu `Novo` tem `Novo projeto` em todas as páginas, e `Novo quadro` e `Nova região` no canvas.",
            "`?` abre esta ajuda e `v` alterna entre o canvas e a lista.",
          ],
        },
      ],
    },

    /* ------------------------------------------------------------------ canvas */
    {
      id: "canvas",
      label: "Canvas",
      title: "O canvas",
      intro: "Cada nuvem é um projeto. O tamanho, o brilho e o pulso dizem-te como está.",
      blocks: [
        {
          kind: "cards",
          items: [
            {
              title: "Tamanho e brilho",
              badge: "trabalho aberto",
              text: "Uma nuvem cresce com as tarefas abertas e fica mais densa, até às 40 tarefas.",
            },
            {
              title: "Pulso",
              badge: "urgência",
              text: "Tem a cor da tarefa aberta mais urgente. Qualquer tarefa `HITL` faz a nuvem pulsar como urgente.",
            },
            {
              title: "Anel",
              badge: "agentes",
              text: "Um anel a girar quer dizer que há agentes a trabalhar. A marca `IA n` diz quantos.",
            },
            {
              title: "Capa",
              badge: "imagem",
              text: "Cada projeto pode ter uma imagem. Arrasta-a, cola-a ou escolhe um ficheiro.",
            },
          ],
        },
        {
          kind: "steps",
          items: [
            {
              title: "Mover",
              text: "Arrasta uma nuvem, um quadro, uma etiqueta ou uma região. A posição grava-se sozinha pouco depois de largares.",
            },
            {
              title: "Ligar",
              text: "Aponta para uma nuvem e aparecem **quatro pontos**, um de cada lado. Arrasta a partir de qualquer um e larga em qualquer sítio da outra nuvem.",
            },
            {
              title: "Editar uma linha",
              text: "Faz duplo clique, ou seleciona-a e carrega em `Enter`. Escolhe o tipo, como `Depende de` ou `Bloqueia`, o `Traço`, a `Cor` e a `Espessura`.",
            },
            {
              title: "Cortar uma linha",
              text: "Seleciona-a e carrega em `Delete` ou `Backspace`.",
            },
            {
              title: "Agrupar com quadros e etiquetas",
              text: "Um **quadro** é um cartão que ligas a projetos. Uma **etiqueta** é uma marca num projeto. Clica num deles para iluminar os projetos do grupo. `Esc` limpa o foco.",
            },
            {
              title: "Marcar uma área",
              text: "`Nova região` desenha uma caixa colorida atrás das nuvens, com um título. Redimensiona-a pelos cantos.",
            },
            {
              title: "Ver tudo",
              text: "`Ver tudo`, ou a tecla `0`, afasta a vista até onde os nomes ainda se leem. Carrega outra vez para caberem todos os projetos. A app lembra-se da tua vista, em separado para o telemóvel e para o computador.",
            },
          ],
        },
        {
          kind: "table",
          head: ["Linha", "Aspeto", "Significado"],
          rows: [
            [
              "De projeto a projeto",
              "depende do tipo que escolheres",
              "Como se relacionam dois projetos. Podes editá-la e cortá-la.",
            ],
            [
              "De quadro a projeto",
              "tracejada, na cor do quadro",
              "O projeto está nesse quadro. Cortar a linha tira-o de lá.",
            ],
            [
              "De etiqueta a projeto",
              "fina e pontilhada",
              "O projeto tem essa etiqueta. Muda-a no painel do projeto.",
            ],
          ],
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "Uma nuvem cresce com as tarefas abertas. O pulso mostra a mais urgente e um anel a girar quer dizer que há agentes a trabalhar.",
            "**Mover**: arrasta. **Ligar**: aponta para uma nuvem, arrasta a partir de um dos **quatro pontos** e larga noutra nuvem.",
            "**Editar uma linha**: duplo clique, ou `Enter` quando está selecionada. **Cortá-la**: `Delete` ou `Backspace`.",
            "Clica num quadro ou numa etiqueta para iluminar os projetos do grupo. `Esc` limpa o foco.",
            "`Ver tudo`, ou `0`, afasta a vista. Carrega outra vez para caberem todos os projetos.",
          ],
        },
      ],
    },

    /* ---------------------------------------------------------------- projects */
    {
      id: "projects",
      label: "Projetos",
      title: "O painel do projeto",
      intro: "Clica numa nuvem para ver o que é o projeto e o que falta fazer.",
      blocks: [
        {
          kind: "text",
          text: "No computador, o painel tem duas colunas: o projeto à esquerda e as tarefas à direita. Num ecrã estreito mostra uma de cada vez, com `Resumo` e `Trabalho` no topo. O endereço de um painel aberto pode ser guardado ou recarregado.",
        },
        {
          kind: "cards",
          items: [
            {
              title: "Fase",
              badge: "em que ponto está",
              text: "De ideia, por descoberta, proposta, construção, revisão e lançamento, até manutenção, ou pausado. A linha **Onde estamos / próximo** di-lo por palavras. `Histórico de fases` guarda cada mudança.",
            },
            {
              title: "Contexto e objetivos",
              badge: "para os agentes",
              text: "Escritos em Markdown. Um agente que leia o projeto recebe exatamente este texto.",
            },
            {
              title: "Repositórios e ligações",
              badge: "referências",
              text: "Repositórios do GitHub e outros endereços que pertencem ao projeto.",
            },
            {
              title: "Relatórios",
              badge: "resultados",
              text: "Relatórios longos dos agentes, em Markdown, versão a versão. As versões antigas ficam marcadas como substituídas.",
            },
            {
              title: "Notas",
              badge: "registo",
              text: "Um diário datado, com categorias (`Nota`, `Decisão`, `Reunião`, `Ideia`, `Problema`) e etiquetas. `Ditar` escreve o que disseres, se o browser o permitir.",
            },
            {
              title: "Pessoas e conversas",
              badge: "contactos",
              text: "Quem está envolvido, e as chamadas, reuniões e mensagens que registaste com essas pessoas.",
            },
          ],
        },
        {
          kind: "bullets",
          items: [
            "**Adicionar várias tarefas**: carrega em `Adicionar tarefas`, ou em `n`, e escreve uma tarefa por linha. Começa a linha com `!!` para urgente, `!` para alta ou `~` para baixa. Acaba-a com `@` e um nome para a atribuir, `#hitl` para a marcar à espera de uma pessoa, ou uma data como `2026-09-30`.",
            "**Ordem**: `Ordenar` muda a ordem. Por omissão é `Urgência`.",
            "**De quem são**: `Todos`, `Só meus` e `Só agentes` filtram por quem as criou.",
            "**As tarefas concluídas** passam para `Concluídas (n)`, por baixo das abertas.",
            "**Ações em massa**: marca várias tarefas para lhes mudar o `Estado…` ou a `Prioridade…`, ou para as eliminar.",
            "**Aspeto**: `Aparência do nó`, no fim da coluna da esquerda, tem a capa, a opacidade dela e o estado do nó.",
            "**Arquivo**: `Arquivar`, no topo, tira o projeto do canvas.",
          ],
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "Clica numa nuvem para abrir o painel. Num ecrã estreito, `Resumo` e `Trabalho` alternam entre o projeto e as tarefas.",
            "Os agentes leem `Contexto` e `Objetivos`: escreve-os como se fosse para alguém novo.",
            "`Adicionar tarefas`, ou `n`: uma tarefa por linha. `!!` urgente, `!` alta, `~` baixa, `@` e um nome, `#hitl`, uma data.",
            "Define a fase e **Onde estamos / próximo**. Os relatórios, as notas, as ligações e as pessoas estão na mesma coluna.",
            "As tarefas concluídas passam para `Concluídas (n)`.",
          ],
        },
      ],
    },

    /* ------------------------------------------------------------------- tasks */
    {
      id: "tasks",
      label: "Tarefas",
      title: "Tarefas",
      intro: "O que significa cada estado e cada prioridade, e como se decide a ordem.",
      blocks: [
        {
          kind: "lifecycle",
          title: "O ciclo de vida de uma tarefa",
          states: [
            { name: "Por triar", tone: "muted", text: "Ainda sem projeto. Espera na Triagem." },
            { name: "A fazer", tone: "muted", text: "Pronta a começar." },
            { name: "Em curso", tone: "orange", text: "Alguém, ou um agente, está a tratar dela." },
            { name: "Em revisão", tone: "orange", text: "Feita, à espera de ser verificada." },
            { name: "Concluída", tone: "teal", text: "Fechada. Conta para a analítica." },
          ],
        },
        {
          kind: "bullets",
          items: [
            "`Bloqueada` quer dizer que alguém não consegue avançar. `Cancelada` fecha uma tarefa sem a contar como feita.",
            "**As prioridades** são `Urgente`, `Alta`, `Média` e `Baixa`.",
            "**Ordem por omissão**: primeiro as tarefas que bloqueiam um agente, depois a prioridade, depois o prazo mais próximo, depois a mais antiga.",
            "**Os prazos** contam em minutos, depois em horas, depois em dias. Usam o fuso horário da instalação.",
            "**As subtarefas** são tarefas normais dentro de outra. A principal mostra quantas estão feitas, por exemplo `2/3`.",
            "**Os anexos** podem ser imagens, ficheiros ou ligações, até 10 MB cada um. As imagens grandes são reduzidas no teu browser.",
            "**Eliminar** pode ser desfeito com `Anular`, logo a seguir.",
          ],
        },
        {
          kind: "table",
          head: ["Tarefas terminadas", "O que acontece"],
          rows: [
            ["Concluída por engano", "Carrega em `Anular`, ou outra vez no botão redondo"],
            ["7 dias depois de concluída ou cancelada", "Passa para o arquivo"],
            [
              "Quando corre o trabalho de arquivo",
              "Os ficheiros das tarefas arquivadas são apagados. A tarefa e o histórico ficam.",
            ],
            ["`Restaurar`, no arquivo", "A tarefa volta. Os ficheiros apagados não."],
          ],
        },
      ],
      help: [
        {
          kind: "lifecycle",
          title: "O ciclo de vida de uma tarefa",
          states: [
            { name: "Por triar", tone: "muted", text: "Ainda sem projeto." },
            { name: "A fazer", tone: "muted", text: "Pronta a começar." },
            { name: "Em curso", tone: "orange", text: "Alguém está a tratar dela." },
            { name: "Em revisão", tone: "orange", text: "À espera de ser verificada." },
            { name: "Concluída", tone: "teal", text: "Fechada." },
          ],
        },
        {
          kind: "bullets",
          items: [
            "A ordem por omissão põe primeiro as tarefas que bloqueiam um agente, depois a prioridade, depois o prazo mais próximo.",
            "`Anular` aparece depois de concluíres ou eliminares uma tarefa.",
            "As tarefas passam para o arquivo 7 dias depois de concluídas ou canceladas. `Restaurar` traz a tarefa de volta, não os ficheiros.",
          ],
        },
      ],
    },

    /* -------------------------------------------------------------------- list */
    {
      id: "list",
      label: "Lista e Triagem",
      title: "A lista e a Triagem",
      intro: "Todas as tarefas numa tabela, e um sítio para as que chegam sem projeto.",
      blocks: [
        {
          kind: "text",
          text: "A [Lista](/?view=list) abre com o trabalho por fazer, do mais urgente para o menos urgente. Os filtros fazem parte do endereço, por isso uma lista filtrada é um link que podes guardar. Num ecrã estreito estão em `Filtros`, ou em `Mais filtros`.",
        },
        {
          kind: "table",
          head: ["Filtro", "O que faz"],
          rows: [
            ["`Pesquisar tarefas`", "Procura no título, no projeto e no responsável"],
            ["`Projeto`, `Responsável`", "Um valor, ou as tarefas que não o têm"],
            ["`Etiqueta`, `Quadro`", "Só os projetos desse grupo"],
            ["`Criadas por`", "`Todos`, `Só meus` ou `Só agentes`"],
            ["`Estado`", "Um ou mais estados"],
            ["`Mostrar`", "`HITL` para as que esperam por ti, ou `Arquivo` para as arquivadas"],
            ["`Ordenar por`", "`Urgência`, nome, criação, atualização ou prazo"],
          ],
        },
        {
          kind: "bullets",
          items: [
            "**A caixa quadrada**, no início da linha, seleciona-a. **O botão redondo**, no fim, conclui-a.",
            "Com linhas selecionadas podes mudar-lhes o estado ou a prioridade, eliminá-las, ou usar `Partilhar seleção` para criar um link de convidado só com essas tarefas.",
            "**A Triagem** guarda as tarefas sem projeto, normalmente vindas do webhook. Escolhe um projeto para cada uma e carrega em `Mover para projeto…`.",
            "**O arquivo** mostra as tarefas antigas, com `Restaurar`. `Purgar agora` apaga os ficheiros das tarefas arquivadas sem esperar pelo trabalho da noite.",
          ],
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "Os filtros fazem parte do endereço: guarda o link para guardar uma lista filtrada.",
            "A caixa quadrada seleciona uma linha e o botão redondo conclui-a.",
            "Seleciona várias linhas para as mudar em conjunto, ou para partilhar só essas com `Partilhar seleção`.",
            "**A Triagem** guarda as tarefas sem projeto. `Mover para projeto…` arruma-as.",
          ],
        },
      ],
    },

    /* --------------------------------------------------------------- approvals */
    {
      id: "approvals",
      label: "Aprovações",
      title: "Aprovações",
      intro: "Quando um agente não pode decidir sozinho, a pergunta vem parar aqui.",
      blocks: [
        {
          kind: "flow",
          title: "Um pedido, passo a passo",
          steps: [
            { label: "Perguntar", text: "O agente envia uma pergunta, com opções se as tiver." },
            { label: "Esperar", text: "A tarefa fica marcada `HITL` e o agente não avança." },
            { label: "Decidir", text: "Lês o contexto e carregas na opção que queres." },
            { label: "Continuar", text: "A resposta fica na tarefa e o agente pode seguir." },
          ],
        },
        {
          kind: "bullets",
          items: [
            "As [Aprovações](/approvals) mostram todos os pedidos por decidir e atualizam em tempo real.",
            "Cada cartão tem o que precisas para decidir: o contexto do agente, uma ligação para a tarefa e as opções dele em botões. Quando só pergunta sim ou não, os botões são `Aprovar` e `Rejeitar`.",
            "Os mesmos botões estão no painel da tarefa e, num pedido sem projeto, na Triagem.",
            "Para responder por palavras, escreve no campo e carrega em `Responder`. O que lá escreveres segue também com a opção em que carregares.",
            "Cada decisão fica registada, com a hora e a forma como foi tomada. Um pedido só pode ser decidido uma vez.",
            "Se deste ao Atlas acesso ao correio, os pedidos dele para ler mensagens estão na mesma página. Escolhes o que pode ler e durante quanto tempo.",
          ],
        },
        {
          kind: "callout",
          tone: "terracotta",
          title: "Quem pode decidir",
          text: "Tu, na app. Uma chave de API só pode decidir se tiver o âmbito separado `approvals:decide`; `agent:act` não chega. Dá esse âmbito apenas a um assistente que transmita a tua própria resposta. Nenhuma chave pode decidir um pedido que ela própria fez, e as chaves criadas a partir de um mandato nunca podem decidir.",
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "Um agente que precise de uma decisão faz um pedido e fica à espera. Carrega numa das opções dele, em `Aprovar`, em `Rejeitar` ou em `Responder`.",
            "O número ao lado de `Aprovações`, na barra, conta os pedidos por decidir.",
            "Pela API, só uma chave com o âmbito `approvals:decide` pode decidir.",
          ],
        },
      ],
    },

    /* ------------------------------------------------------------ control room */
    {
      id: "control-room",
      label: "Sala de controlo",
      title: "Sala de controlo, atividade, analítica e pesquisa",
      intro: "As páginas que te dizem o que se passa.",
      blocks: [
        {
          kind: "cards",
          items: [
            {
              title: "Hoje",
              badge: "sala",
              text: "Os eventos de hoje na agenda e quantas mensagens tens por ler.",
            },
            {
              title: "Esperam por mim",
              badge: "sala",
              text: "Pedidos de aprovação e tarefas bloqueadas. A partir de 5, diz `fila cheia`.",
            },
            {
              title: "Para mim",
              badge: "sala",
              text: "As tuas tarefas abertas, primeiro as atrasadas e as de hoje.",
            },
            {
              title: "Projetos",
              badge: "sala",
              text: "Os projetos com trabalho aberto. `Parado` quer dizer que nada foi feito há 7 dias ou mais.",
            },
          ],
        },
        {
          kind: "bullets",
          items: [
            "A [Sala de controlo](/sala) abre depois de entrares e atualiza em tempo real.",
            "A [Atividade](/activity) é o registo: quem, ou que agente, fez o quê, do mais recente para o mais antigo.",
            "A [Analítica](/analytics) mostra os totais, o ciclo mediano e a carga de cada responsável em 7, 30 ou 90 dias.",
            "A [Pesquisa](/search) procura em projetos, tarefas, notas, quadros e etiquetas. Escreve pelo menos dois caracteres.",
          ],
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "A [Sala de controlo](/sala) mostra o dia de hoje, o que espera por ti, as tuas tarefas e os projetos com trabalho aberto.",
            "A [Atividade](/activity) é o registo e a [Analítica](/analytics) tem os números de 7, 30 ou 90 dias.",
            "A [Pesquisa](/search) procura em projetos, tarefas, notas, quadros e etiquetas.",
          ],
        },
      ],
    },

    /* ----------------------------------------------------------------- sharing */
    {
      id: "sharing",
      label: "Partilhar",
      title: "Partilhar com convidados",
      intro: "Dá a alguém uma parte do trabalho sem lhe criares uma conta.",
      blocks: [
        {
          kind: "steps",
          items: [
            {
              title: "Criar o link",
              text: "Carrega em `Partilhar` num projeto para partilhar as tarefas abertas dele, ou seleciona tarefas na lista e carrega em `Partilhar seleção`. Dá um nome ao link.",
            },
            {
              title: "Escolher quanto tempo dura",
              text: "Em `Validade`: 3 horas, 24 horas, 7 dias, 30 dias ou `Nunca`. Um link dura **30 dias** se não escolheres outra coisa. Com notas permitidas, são 3 horas por omissão.",
            },
            {
              title: "Escolher o que o convidado pode fazer",
              text: "`Permitir concluir tarefas` e, num projeto, também `Permitir notas (leitura + escrita)`. São independentes: podes permitir uma sem a outra.",
            },
            {
              title: "Copiar",
              text: "O endereço só é mostrado **uma vez**. A app guarda apenas uma impressão digital dele, por isso ninguém o pode ir buscar depois.",
            },
            {
              title: "Cortar o acesso",
              text: "`Revogar`, na mesma janela, corta o link na hora. A lista mostra também quantas vezes cada link foi usado.",
            },
          ],
        },
        {
          kind: "bullets",
          items: [
            "O convidado vê o título, a descrição, o estado, a prioridade e o prazo das tarefas partilhadas. Não vê nomes de agentes, as tuas notas nem outros projetos, a não ser que tenhas permitido notas nesse projeto.",
            "Lê as descrições antes de partilhar: o convidado também as pode ler.",
            "Um convidado só pode editar e apagar as notas que escreveu com esse link, e reabrir as tarefas que concluiu com ele.",
            "Um link revogado, expirado ou que nunca existiu mostra a mesma página.",
            "Os links de convidado precisam de `SHARE_TOKEN_PEPPER` no servidor.",
            "Os agentes podem ler e escrever as notas de um link por HTTP, em `/api/share/<token>/notes`. Os limites são 60 leituras e 20 escritas por minuto.",
          ],
        },
        {
          kind: "callout",
          tone: "terracotta",
          title: "O link é uma credencial",
          text: "Quem o tiver entra. Cria um link por pessoa, com uma validade curta, e revoga-o quando o trabalho acabar.",
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "`Partilhar` num projeto, ou `Partilhar seleção` na lista, cria um link para alguém sem conta.",
            "Um link dura 30 dias se não escolheres outra coisa, ou 3 horas quando permite notas.",
            "O endereço só é mostrado uma vez. `Revogar` corta-o na hora.",
            "O convidado só vê as tarefas partilhadas, com as descrições.",
          ],
        },
      ],
    },

    /* ------------------------------------------------------------------ agents */
    {
      id: "agents",
      label: "Agentes e chaves",
      title: "Agentes e chaves",
      intro: "Como entra um agente, e que tipo de chave lhe deves dar.",
      blocks: [
        {
          kind: "table",
          head: ["Comparar", "Chave de mandato", "Chave global"],
          rows: [
            ["Cria-se em", "[Sentinela](/sentinela)", "[Definições](/settings)"],
            ["Funciona", "nos projetos que marcares", "em todos os projetos"],
            ["Limitada por", "capacidades, orçamento e data de fim", "os âmbitos dela"],
            ["Serve para", "o MCP", "o webhook e a API de agente"],
            ["Dá-a a", "qualquer agente", "só sistemas em que confias a sério"],
          ],
        },
        {
          kind: "table",
          head: ["Âmbito de uma chave global", "O que permite"],
          rows: [
            [
              "`ingest`",
              "Criar tarefas pelo webhook, e atualizar as que esta chave criou ou que estão atribuídas ao agente dela",
            ],
            ["`agent:read`", "Ler tarefas, projetos, a agenda e o briefing"],
            ["`agent:act`", "Comentar, mudar e delegar tarefas, escrever notas e eventos"],
            [
              "`approvals:decide`",
              "Decidir pedidos de aprovação por ti. Desligado, a não ser que o marques.",
            ],
            [
              "`tasks:any`",
              "Com `ingest`: atualizar qualquer tarefa, para um processo que mantém os estados a par. Desligado, a não ser que o marques.",
            ],
          ],
        },
        {
          kind: "bullets",
          items: [
            "**Criar uma chave global**: nas [Definições](/settings), em `Chaves de API`, dá-lhe um nome, marca os âmbitos e carrega em `Criar chave`. A chave só é mostrada uma vez.",
            "**Revogá-la**: `Revogar` e depois `Revogar chave`. Deixa de funcionar no pedido seguinte.",
            "**Dá às chaves o nome de quem as usa**. O nome aparece como autor no registo de atividade.",
            "**Delegar**, se tiveres o Hermes: abre uma tarefa e usa `Delegar para`, junta `Instruções (opcional)` e carrega em `Delegar`. A app envia a tarefa e o contexto do projeto ao teu servidor Hermes. `Cancelar delegação` volta atrás.",
            "**Resultados**: uma tarefa concluída mostra o resultado do agente em Markdown. O progresso aparece como comentários no registo de atividade.",
          ],
        },
        {
          kind: "callout",
          tone: "terracotta",
          title: "Nada de chaves em ficheiros partilhados",
          text: "Põe a chave numa variável de ambiente ou num gestor de segredos, nunca num repositório. Nenhum agente precisa da chave de serviço do Supabase.",
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "**Chave de mandato**: cria-se na [Sentinela](/sentinela) para um agente, nos projetos que marcares. Usa-a para o MCP.",
            "**Chave global**: cria-se nas [Definições](/settings) e funciona em todos os projetos, dentro dos âmbitos dela. Só para sistemas em que confias.",
            "Âmbitos: `ingest`, `agent:read`, `agent:act`, `approvals:decide` e `tasks:any`. Marca só aquilo de que o sistema precisa.",
            "Uma chave só é mostrada uma vez. Depois de `Revogar`, deixa de funcionar no pedido seguinte.",
          ],
        },
      ],
    },

    /* ---------------------------------------------------------------- mandates */
    {
      id: "mandates",
      label: "Mandatos",
      title: "Mandatos",
      intro: "A tua autorização por escrito a um agente: onde, o quê, quanto e até quando.",
      blocks: [
        {
          kind: "flow",
          title: "Um mandato novo",
          steps: [
            {
              label: "Modelo",
              text: "Na [Sentinela](/sentinela), carrega em `Novo mandato` e escolhe um modelo de mandato. Traz capacidades, modelos de IA, um orçamento e um último dia, que podes mudar. Os que precisam do gateway de modelos ficam desligados até o configurares.",
            },
            { label: "Agente", text: "Escolhe o agente a quem se destina." },
            { label: "Projetos", text: "Marca os projetos. Nenhum vem marcado." },
            {
              label: "Chave",
              text: "Carrega em `Criar e gerar chave`. A chave só é mostrada uma vez.",
            },
          ],
          note: "O agente tem de existir antes. Adiciona-o nas [Definições](/settings), em `Agentes`.",
        },
        {
          kind: "table",
          head: ["Capacidade", "O que o agente pode fazer"],
          rows: [
            ["`project.read`, `task.read`", "Ler o projeto e as tarefas dele"],
            ["`task.write`", "Criar tarefas, e mudar as que criou ou lhe foram atribuídas"],
            ["`note.write`", "Comentar tarefas"],
            [
              "`report.write`, `check.report`",
              "Juntar relatórios, e reportar o resultado de uma verificação",
            ],
            ["`phase.write`", "Mudar a fase do projeto"],
            ["`approval.request`", "Pedir-te uma decisão"],
            ["`session.open`", "Registar as sessões de trabalho dele"],
            [
              "`calendar.read`, `calendar.write`",
              "Ler e mudar a tua agenda. Nenhum modelo de mandato as inclui.",
            ],
          ],
        },
        {
          kind: "table",
          head: ["Botão", "O que faz"],
          rows: [
            ["`Pausar`", "As chaves dele deixam de funcionar na hora. Dizes o motivo."],
            ["`Retomar`", "Volta a ativá-lo. Só tu podes."],
            ["`Prolongar`", "Junta 30 ou 90 dias, até 366 dias desde o dia em que foi criado"],
            ["`Editar orçamento`", "Muda os limites por dia, por mês e em tokens por minuto"],
            ["`Nova chave`", "Cria uma chave nova e desliga as antigas"],
            ["`Revogar`", "Acaba com o mandato de vez"],
          ],
        },
        {
          kind: "bullets",
          items: [
            "Um mandato dura 30 dias por omissão, ou 90 numa verificação recorrente.",
            "Um mandato com contador de API precisa de um orçamento e de uma lista de modelos com preço conhecido, que vem do gateway LLM (opcional). Um mandato de subscrição não tem orçamento em euros.",
            "Decidir aprovações, e mexer em mandatos ou chaves, nunca é uma capacidade.",
            "Cada mudança fica no registo de auditoria.",
          ],
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "Um mandato diz em que projetos um agente trabalha, o que pode fazer, quanto pode gastar e até quando.",
            "Na [Sentinela](/sentinela), `Novo mandato`: modelo, agente, projetos e depois `Criar e gerar chave`. A chave só é mostrada uma vez.",
            "`Pausar` trava-o na hora, e só tu podes `Retomar`. `Nova chave` troca a chave. `Revogar` é definitivo.",
          ],
        },
      ],
    },

    /* ---------------------------------------------------------------- sentinel */
    {
      id: "sentinel",
      label: "Sentinela",
      title: "A Sentinela e o botão de parar",
      intro: "Quanto custam os agentes, o que fizeram, e como parar todos.",
      blocks: [
        {
          kind: "text",
          text: "A página [Sentinela](/sentinela) funciona sempre: os mandatos, as sessões e `Parar tudo` não precisam de mais nada. O **processo** da Sentinela é opcional: verifica tudo a cada minuto e pausa um mandato quando algo está mal. Nunca pode retomar um.",
        },
        {
          kind: "cards",
          items: [
            {
              title: "Gasto",
              badge: "gateway",
              text: "O que os mandatos gastaram hoje e este mês, por fornecedor, agente e projeto. Precisa do gateway LLM.",
            },
            {
              title: "Eventos",
              badge: "processo",
              text: "O que o processo encontrou e o que fez. `Marcar resolvido` fecha um evento.",
            },
            {
              title: "Sinais de vida",
              badge: "processo",
              text: "Se os serviços de fundo estão vivos. 15 minutos sem sinal contam como parado.",
            },
            {
              title: "Sessões",
              badge: "agentes de código",
              text: "A última sessão de trabalho que cada mandato registou.",
            },
          ],
        },
        {
          kind: "table",
          head: ["O processo vê", "O que faz"],
          rows: [
            ["Um mandato a 100% do orçamento", "Pausa-o e avisa-te"],
            ["3 pedidos recusados em 10 minutos, fora do mandato", "Pausa-o e avisa-te"],
            ["A mesma tarefa mexida vezes sem conta, ou uma enxurrada de tarefas novas", "Pausa-o"],
            ["Um serviço parado há 15 minutos", "Avisa-te"],
          ],
        },
        {
          kind: "steps",
          items: [
            {
              title: "Parar tudo",
              text: "Carrega em `Parar tudo`, escreve a palavra que a janela pede e confirma com `Parar tudo agora`.",
            },
            {
              title: "O que para",
              text: "Todos os mandatos ativos ficam pausados, todas as chaves globais ficam suspensas e as chaves do gateway são desligadas.",
            },
            {
              title: "O que não para",
              text: "Um agente que chame um modelo com uma chave própria do fornecedor continua a gastar. Trava esse gasto no fornecedor.",
            },
            {
              title: "Recomeçar",
              text: "Carrega em `Retomar` em cada mandato que ainda queres. A página também oferece reativar as chaves globais.",
            },
          ],
        },
        {
          kind: "callout",
          tone: "orange",
          title: "Antes de retomar",
          text: "Se foi o processo a pausar um mandato, lê primeiro o evento. Se a causa se mantiver, volta a ser pausado num minuto. Um mandato para as tuas próprias sessões de código é só vigiado, nunca pausado pelo processo.",
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "`Parar tudo` pausa todos os mandatos e suspende todas as chaves globais. Antes, pede-te que escrevas uma palavra.",
            "Não para um agente que use uma chave própria do fornecedor. Define limites também no fornecedor.",
            "O processo (opcional) pausa um mandato que chegue ao orçamento, ou que insista em pedir coisas fora dele. Só tu podes `Retomar`.",
          ],
        },
      ],
    },

    /* --------------------------------------------------------------------- mcp */
    {
      id: "mcp",
      label: "Ligar por MCP",
      title: "Ligar um agente por MCP",
      intro:
        "O Claude Code, o opencode ou qualquer outro cliente MCP pode ler e escrever tarefas com uma chave de mandato.",
      blocks: [
        {
          kind: "steps",
          items: [
            {
              title: "Criar um mandato",
              text: "Vê [Mandatos](#mandates). Marca só os projetos de que o agente precisa.",
            },
            {
              title: "Guardar a chave",
              text: "Põe-na na variável de ambiente `TORRELUME_KEY`, na máquina onde o agente corre.",
            },
            {
              title: "Juntar o servidor",
              text: "Usa um dos exemplos abaixo. O endereço é o desta instalação.",
            },
            {
              title: "Testar",
              text: "Pede ao agente que chame `project_get` sem argumentos. Lista os projetos do mandato.",
            },
          ],
        },
        { kind: "code", label: "Claude Code", text: SAMPLES.mcpClaude },
        { kind: "code", label: "opencode (opencode.json)", text: SAMPLES.mcpOpencode },
        {
          kind: "table",
          head: ["Ferramenta", "Capacidade", "O que faz"],
          rows: [
            [
              "`project_get`",
              "`project.read`",
              "Contexto, objetivos, fase, tarefas abertas e relatórios",
            ],
            ["`task_list`", "`task.read`", "As tarefas de um projeto, com filtros"],
            [
              "`task_create`",
              "`task.write`",
              "Uma tarefa nova, nunca `urgent`, no máximo 20 por hora",
            ],
            ["`task_update`", "`task.write`", "Muda uma tarefa que criou ou lhe foi atribuída"],
            ["`task_comment`", "`note.write`", "Um comentário de progresso"],
            ["`report_attach`", "`report.write`", "Um relatório longo em Markdown, com versões"],
            ["`phase_set`", "`phase.write`", "A fase e a nota dela, com uma ligação como prova"],
            [
              "`approval_request`",
              "`approval.request`",
              "Uma pergunta para ti, no máximo 3 abertas de cada vez",
            ],
            [
              "`calendar_list`, `calendar_create`, `calendar_update`, `calendar_cancel`",
              "`calendar.read`, `calendar.write`",
              "A tua agenda",
            ],
          ],
        },
        {
          kind: "bullets",
          items: [
            "Uma recusa diz porquê, por exemplo `project_not_in_mandate`, `capability_missing` ou `mandate_paused`.",
            "Os limites são 120 pedidos por minuto por chave e 240 por mandato.",
            "Repetir é seguro com a mesma `idempotency_key`: o agente recebe outra vez o primeiro resultado.",
          ],
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "Cria um mandato, põe a chave em `TORRELUME_KEY` e aponta o cliente para `{site}/api/mcp`.",
            "Testa com `project_get`, que lista os projetos do mandato.",
            "Uma recusa diz porquê, por exemplo `capability_missing`.",
          ],
        },
        { kind: "code", label: "Claude Code", text: SAMPLES.mcpClaude },
      ],
    },

    /* --------------------------------------------------------------------- api */
    {
      id: "api",
      label: "Webhook e API",
      title: "O webhook e a API de agente",
      intro: "Para scripts, ferramentas de automação e assistentes, com uma chave global.",
      blocks: [
        {
          kind: "text",
          text: "**O webhook** recebe uma mensagem JSON por pedido, até 64 KB. O `type` é `task.create`, `task.update`, `approval.request` ou `note`. Uma tarefa sem `project` vai para a Triagem.",
        },
        { kind: "code", label: "Criar uma tarefa", text: SAMPLES.ingest },
        {
          kind: "table",
          head: ["Resposta", "Significado"],
          rows: [
            ["`201`", "Criada, com o `task_id`"],
            ["`200`", "Atualizada, ou a nota foi junta"],
            [
              "`200` com `replayed`",
              "A mesma `idempotency_key` e o mesmo corpo: nada foi duplicado",
            ],
            ["`409`", "A mesma `idempotency_key` com outro corpo"],
            ["`401`, `403`", "Chave errada, ou falta um âmbito"],
            ["`413`, `422`", "Demasiado grande, ou a mensagem não é válida"],
          ],
        },
        {
          kind: "table",
          head: ["API de agente", "Âmbito", "O que faz"],
          rows: [
            [
              "`GET /api/agent/briefing`",
              "`agent:read`",
              "Aprovações por decidir, tarefas urgentes, prazos nas próximas 48 horas e contagens por projeto",
            ],
            [
              "`GET /api/agent/projects`",
              "`agent:read`",
              "Os projetos, com as contagens de abertas",
            ],
            [
              "`GET /api/agent/tasks`",
              "`agent:read`",
              "Tarefas, filtradas por `status`, `project`, `assignee` ou `hitl`, no máximo 200",
            ],
            [
              "`GET /api/agent/tasks/<id>`",
              "`agent:read`",
              "Uma tarefa, com o contexto e os eventos recentes",
            ],
            ["`PATCH /api/agent/tasks/<id>`", "`agent:act`", "Mudar a tarefa"],
            [
              "`POST /api/agent/tasks/<id>/comment`",
              "`agent:act`",
              "Juntar um comentário. `/status` e `/delegate` funcionam da mesma maneira.",
            ],
            [
              "`POST /api/agent/tasks/<id>/approve`",
              "`approvals:decide`",
              "Decidir um pedido de aprovação",
            ],
            [
              "`POST /api/agent/projects/<ref>/notes`",
              "`agent:act`",
              "Escrever uma nota no projeto",
            ],
            ["`GET /api/agent/calendar/events`", "`agent:read`", "Os eventos de um período"],
          ],
        },
        { kind: "code", label: "Ler o briefing", text: SAMPLES.briefing },
        {
          kind: "bullets",
          items: [
            "`GET /api/health` não precisa de chave. Responde `200` enquanto a base de dados responder e `503` quando não, por isso qualquer monitor de disponibilidade o pode vigiar.",
            "Com uma chave `agent:read`, quem chama lê todos os projetos. Para o agente de outra pessoa, usa uma chave de mandato.",
            "Os limites são 240 pedidos por minuto por chave, e 30 tarefas urgentes ou pedidos de aprovação por hora. Acima disso a resposta é `429`.",
          ],
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "`POST /api/webhooks/ingest` cria e atualiza tarefas, com uma chave que tenha o âmbito `ingest`.",
            "A mesma `idempotency_key` com o mesmo corpo nunca cria uma segunda tarefa.",
            "`/api/agent/…` lê com `agent:read`, age com `agent:act` e decide com `approvals:decide`.",
            "`GET /api/health` está aberto a monitores de disponibilidade.",
          ],
        },
      ],
    },

    /* ------------------------------------------------------------------- atlas */
    {
      id: "atlas",
      label: "Atlas",
      title: "Atlas, o assistente (opcional)",
      intro:
        "Três partes separadas: triagem das tarefas urgentes, conversa e chamadas de voz. Liga só o que quiseres.",
      blocks: [
        {
          kind: "flow",
          title: "De uma tarefa urgente ao teu telemóvel",
          steps: [
            { label: "Tarefa", text: "Uma tarefa passa a urgente, ou um agente fica bloqueado." },
            { label: "Triagem", text: "Um modelo lê-a e dá um veredicto." },
            { label: "Veredicto", text: "`critical`, `notify` ou `ignore`." },
            {
              label: "Aviso",
              text: "`critical` chega-te pelo Telegram na hora. `notify` espera pelo briefing seguinte.",
            },
          ],
          note: "A mesma tarefa não é triada duas vezes em 6 horas.",
        },
        {
          kind: "bullets",
          items: [
            "**Modelos**: em `Modelos de triagem do Atlas`, nas [Definições](/settings), escolhe um `Principal` e uma `Reserva`. `Testar` faz uma chamada real e mostra o tempo e o custo.",
            "**Horário de silêncio**: a definição `ATLAS_QUIET_HOURS`, das 23:00 às 08:00 por omissão, no fuso horário da instalação. Nesse período, o modelo é instruído a tratar como críticos só os incidentes de produção.",
            "**O que a triagem envia para fora**: a tarefa, com a descrição, e o nome do projeto seguem para o fornecedor do modelo que escolheste.",
            "**Conversa**: a página [Atlas](/atlas) fala com o teu servidor Hermes. Se o Atlas quiser correr um comando que precise de autorização, a página mostra o comando e pergunta-te.",
            "**Voz**: `Ligar ao Atlas` abre o ecrã da chamada, e a chamada começa quando carregas em `Ligar`. O Atlas lê em voz alta o que vai fazer e espera pelo teu sim.",
            "**Limites das chamadas**: 30 minutos por chamada, 120 minutos por dia e 30 € por mês, se não mudares `ATLAS_CALL_MAX_MINUTES`, `ATLAS_CALL_DAY_MINUTES` ou `ATLAS_CALL_MONTH_EUR`.",
            "**Registo**: `Chamadas` guarda a transcrição, as ferramentas usadas e o custo de cada chamada. Podes apagar uma chamada.",
          ],
        },
        {
          kind: "callout",
          tone: "orange",
          title: "Dois modelos, dois papéis",
          text: "O modelo que tria as tarefas escolhe-se nas Definições. O modelo com que o Atlas conversa define-se no teu servidor Hermes.",
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "**Triagem**: um modelo lê as tarefas urgentes e bloqueadas. `critical` avisa-te pelo Telegram; `notify` espera pelo briefing.",
            "**Conversa**: a página [Atlas](/atlas), ligada ao teu servidor Hermes.",
            "**Voz**: `Ligar ao Atlas`. Lê cada ação em voz alta e espera pelo teu sim.",
            "Escolhe os modelos da triagem nas [Definições](/settings).",
          ],
        },
      ],
    },

    /* -------------------------------------------------------------------- mail */
    {
      id: "mail",
      label: "Correio",
      title: "Correio (opcional)",
      intro: "Todas as tuas contas numa só caixa de entrada, ao lado dos projetos a que pertencem.",
      blocks: [
        {
          kind: "steps",
          items: [
            {
              title: "Adicionar uma conta",
              text: "No [Correio](/correio), abre `Contas` e carrega em `Adicionar conta`. Serve qualquer fornecedor com IMAP e SMTP. `Testar ligação` verifica as definições.",
            },
            {
              title: "Usar uma palavra-passe de aplicação",
              text: "O Gmail e alguns outros fornecedores pedem uma palavra-passe de aplicação em vez da normal. A app guarda-a cifrada, no Vault do teu projeto Supabase.",
            },
            {
              title: "Ler e responder",
              text: "A caixa de entrada mostra todas as contas juntas. Abre uma mensagem para usar `Responder`, `Responder a todos`, `Reencaminhar`, `Arquivar` ou `Sinalizar`.",
            },
          ],
        },
        {
          kind: "bullets",
          items: [
            "**Do correio ao trabalho**: `Criar tarefa` faz de uma mensagem uma tarefa. `Associar a projeto` liga-a a um projeto.",
            "**As imagens remotas** ficam bloqueadas até carregares em `Mostrar imagens`.",
            "**Os rascunhos** guardam-se sozinhos na pasta de rascunhos da própria conta.",
            "**Enviar mais tarde**: `Agendar envio`. O trabalho agendado do correio tem de estar a correr. Uma mensagem com mais de 24 horas de atraso fica retida, não é enviada.",
            "**Etiquetas e regras**: as `Regras` etiquetam, movem, associam ou marcam como lidas as mensagens novas. Nunca apagam, reencaminham nem respondem.",
            "**Anexos**: até 20 MB numa mensagem.",
          ],
        },
        {
          kind: "callout",
          tone: "terracotta",
          title: "O Atlas e o teu correio",
          text: "O Atlas não pode ler correio a não ser que o permitas, conta a conta. Depois pede uma janela: só os cabeçalhos ou também o conteúdo, no máximo durante 2 horas. Decides cada pedido, vês o que leu e podes fechar a janela a qualquer momento.",
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "`Contas` e depois `Adicionar conta`: qualquer fornecedor com IMAP e SMTP. O Gmail pede uma palavra-passe de aplicação.",
            "`Criar tarefa` e `Associar a projeto` ligam uma mensagem ao teu trabalho.",
            "`Agendar envio` precisa dos trabalhos agendados a correr.",
            "O Atlas só pode ler correio numa janela que tenhas permitido, no máximo durante 2 horas.",
          ],
        },
      ],
    },

    /* ---------------------------------------------------------------- calendar */
    {
      id: "calendar",
      label: "Agenda",
      title: "Agenda",
      intro: "A tua agenda no {app}, com uma cópia opcional no calendário que já usas.",
      blocks: [
        {
          kind: "bullets",
          items: [
            "**Vistas**: `Semana`, `Mês` ou uma lista dos próximos dias.",
            "**Evento novo**: carrega em `Novo evento` e dá-lhe um título, uma data e uma hora, ou escolhe `Dia inteiro`. Podes ligá-lo a um projeto ou a uma tarefa.",
            "**Os participantes** são os teus contactos. Ficam no {app} e não são convidados. Depois da reunião, `Como correu?` regista o que se falou.",
            "**Convites** (opcional): com as definições `CALENDAR_…`, cada evento segue por email para o endereço em `CALENDAR_INVITE_TO` e aparece também no teu calendário habitual. `Reenviar` envia o convite outra vez.",
            "**Os lembretes** (opcional) chegam pelo Telegram. Precisam do bot e dos trabalhos agendados.",
            "**As horas** usam o fuso horário da instalação, definido em `APP_TIMEZONE`.",
          ],
        },
        {
          kind: "callout",
          tone: "muted",
          title: "Só num sentido",
          text: "As mudanças vão do {app} para o teu outro calendário. Um evento que cries ou movas lá não volta para cá.",
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "`Novo evento` marca um evento. Se quiseres, liga-o a um projeto ou a uma tarefa.",
            "Com as definições `CALENDAR_…`, cada evento segue também por email para o teu calendário. O que mudares lá não volta para cá.",
            "Os lembretes chegam pelo Telegram, se estiver configurado.",
          ],
        },
      ],
    },

    /* ---------------------------------------------------------------- contacts */
    {
      id: "contacts",
      label: "Contactos",
      title: "Contactos",
      intro: "Pessoas, organizações e o que falaste com elas.",
      blocks: [
        {
          kind: "bullets",
          items: [
            "**Pessoas e organizações**: `Nova pessoa` e `Nova organização`. Uma organização pode ter domínios de email, para as pessoas serem associadas a ela.",
            "**Importar**: `Importar` lê um CSV do Google Contactos ou um ficheiro vCard, como o que se exporta de um iPhone. O ficheiro é lido no teu browser e vês o que vai mudar antes de gravar. As pessoas que já existem só recebem o que lhes falta.",
            "**Conversas**: `Registar conversa` guarda uma chamada, reunião, mensagem ou visita, com o próximo passo. Também pode criar a tarefa de seguimento.",
            "**Transcrições de chamadas**: `Colar transcrição` regista uma chamada a partir do texto. `Resumir` envia o texto ao modelo escolhido nas Definições, ou então escreves tu o resumo.",
            "**Projetos**: junta pessoas a um projeto, com o papel de cada uma. As conversas delas aparecem no painel do projeto.",
          ],
        },
        {
          kind: "callout",
          tone: "muted",
          title: "Dados pessoais",
          text: "Os contactos são dados de outras pessoas, guardados no teu projeto Supabase. Fica só com o que precisas e apaga as pessoas com quem já não trabalhas.",
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "`Nova pessoa`, `Nova organização`, ou `Importar` do Google Contactos (CSV) ou de um ficheiro vCard.",
            "`Registar conversa` guarda uma chamada ou reunião, com o próximo passo.",
            "Junta pessoas a um projeto para veres as conversas delas no painel.",
          ],
        },
      ],
    },

    /* ------------------------------------------------------------------- phone */
    {
      id: "phone",
      label: "No telemóvel",
      title: "No telemóvel",
      intro: "A mesma app, arrumada para uma só mão.",
      blocks: [
        {
          kind: "bullets",
          items: [
            "**Instalar**: abre `{site}` no browser do telemóvel e escolhe Adicionar ao ecrã principal. É preciso HTTPS. Entrar com um código funciona dentro da app instalada.",
            "**A barra de baixo** tem `Sala`, `Aprovações`, `Triagem` e `Mais`. A lista e o canvas estão em `Mais`.",
            "**O canvas é só para ver** no telemóvel. Podes deslocar, aproximar e abrir projetos. Mover nuvens e desenhar linhas precisa de um ecrã maior.",
            "**As chamadas de voz** precisam do microfone, por isso o browser pede autorização da primeira vez.",
            "**Numa rede privada**, liga o telemóvel à VPN antes de abrires a app.",
          ],
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "Abre `{site}` e escolhe Adicionar ao ecrã principal para instalar a app. É preciso HTTPS.",
            "A lista e o canvas estão em `Mais`. No telemóvel o canvas é só para ver.",
          ],
        },
      ],
    },

    /* --------------------------------------------------------------- shortcuts */
    {
      id: "shortcuts",
      label: "Atalhos",
      title: "Atalhos de teclado",
      intro: "No Windows e no Linux, usa Ctrl em vez de ⌘.",
      blocks: [
        {
          kind: "keys",
          rows: [
            { keys: ["⌘", "K"], does: "Abrir a paleta" },
            { keys: ["?"], does: "Abrir a ajuda" },
            { keys: ["v"], does: "Alternar entre o canvas e a lista" },
            { keys: ["0"], does: "Canvas: `Ver tudo`. Outra vez: todos os projetos" },
            { keys: ["n"], does: "Painel do projeto: `Adicionar tarefas`" },
            {
              keys: ["Enter"],
              does: "Abrir o projeto ou a tarefa em foco, ou editar a linha selecionada",
            },
            { keys: ["Delete", "Backspace"], does: "Cortar a linha selecionada" },
            { keys: ["⌘", "V"], does: "Colar uma imagem como capa" },
            {
              keys: ["Esc"],
              does: "Fechar a janela de cima, ou limpar o foco num quadro ou etiqueta",
            },
          ],
        },
      ],
      help: [
        {
          kind: "keys",
          rows: [
            { keys: ["⌘", "K"], does: "Abrir a paleta" },
            { keys: ["?"], does: "Abrir esta ajuda" },
            { keys: ["v"], does: "Alternar entre o canvas e a lista" },
            { keys: ["0"], does: "Canvas: `Ver tudo`" },
            { keys: ["n"], does: "Painel do projeto: `Adicionar tarefas`" },
            { keys: ["Esc"], does: "Fechar a janela de cima, ou limpar o foco" },
          ],
        },
      ],
    },

    /* ------------------------------------------------------------- maintenance */
    {
      id: "maintenance",
      label: "Manutenção",
      title: "Manter tudo a funcionar",
      intro: "Trabalhos agendados, atualizações e cópias dos teus dados.",
      blocks: [
        {
          kind: "table",
          head: ["Trabalho agendado", "De quanto em quanto tempo", "O que faz"],
          rows: [
            ["`/api/cron/calendar-remind`", "a cada minuto", "Envia os lembretes da agenda"],
            ["`/api/cron/mail-outbox`", "a cada minuto", "Envia o correio agendado"],
            [
              "`/api/cron/mail-windows`",
              "a cada minuto",
              "Diz-te o que o Atlas leu numa janela de correio que terminou",
            ],
            [
              "`/api/cron/atlas-calls`",
              "a cada minuto",
              "Fecha as chamadas de voz que foram cortadas",
            ],
            [
              "`/api/cron/gateway-reconcile`",
              "a cada minuto",
              "Mantém as chaves do gateway a par dos mandatos",
            ],
            [
              "`/api/cron/mail-rules`",
              "a cada 5 minutos",
              "Aplica as regras do correio às mensagens novas",
            ],
            [
              "`/api/cron/mail-digest`",
              "a cada 5 minutos",
              "Prepara o resumo do correio quando chega a hora",
            ],
            [
              "`/api/cron/archive`",
              "uma vez por dia",
              "Arquiva as tarefas terminadas há 7 dias e apaga os ficheiros das arquivadas",
            ],
          ],
        },
        {
          kind: "bullets",
          items: [
            "Cada trabalho é um pedido POST com o valor de `CRON_SECRET` no cabeçalho `X-Cron-Secret`. Só precisas dos trabalhos das integrações que usas.",
            "**Atualizações**: quando o servidor passa a correr uma versão mais recente, uma página aberta oferece `Atualizar`. Isso recarrega a página, por isso guarda primeiro o que estiveres a escrever. `Mais tarde` esconde o aviso durante 30 minutos.",
            "**Cópias de segurança**: os teus dados estão no Supabase, na base de dados e no armazenamento de ficheiros. Copia os dois e confirma que os consegues restaurar. A app não faz cópias.",
            "**Os segredos** vivem no ambiente do servidor. Nunca ponhas uma chave num ficheiro que vá para um repositório.",
            "**Vigiar**: aponta um monitor de disponibilidade para `{site}/api/health`.",
          ],
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "Os lembretes, o correio agendado e o arquivo só correm se um agendador chamar `/api/cron/…`.",
            "Quando há uma versão nova a correr, `Atualizar` recarrega a página. Guarda primeiro o que estiveres a escrever.",
            "Faz cópias da base de dados e do armazenamento de ficheiros do teu projeto Supabase.",
          ],
        },
      ],
    },

    /* --------------------------------------------------------- troubleshooting */
    {
      id: "troubleshooting",
      label: "Problemas",
      title: "Quando algo corre mal",
      intro: "As causas habituais, e o que ver primeiro.",
      blocks: [
        {
          kind: "cards",
          items: [
            {
              title: "O código de entrada não chega",
              badge: "entrada",
              text: "A página dá a mesma resposta para qualquer endereço. Confirma que `ADMIN_EMAIL`, no servidor, é o teu, e depois vê as definições de email do projeto Supabase e a pasta de spam.",
            },
            {
              title: "O email traz um link, não um código",
              badge: "entrada",
              text: "O modelo de email no Supabase tem de mostrar o código. O texto a usar está em `docs/self-hosting.md`.",
            },
            {
              title: "O código é recusado",
              badge: "entrada",
              text: "Usa o código do email mais recente. `Reenviar código` volta a funcionar quando a contagem acabar.",
            },
            {
              title: "`Sem acesso` depois de entrar",
              badge: "entrada",
              text: "A conta ainda não tem o papel de administrador. Vê [Primeiros passos](#start).",
            },
            {
              title: "`Ambiente não configurado`",
              badge: "servidor",
              text: "Faltam no servidor as definições do Supabase ou `ADMIN_EMAIL`.",
            },
            {
              title: "O ponto na barra está laranja",
              badge: "tempo real",
              text: "A ligação em tempo real caiu e está a voltar. Podes continuar a trabalhar. Se ficar assim, recarrega a página.",
            },
            {
              title: "Um link de convidado não abre",
              badge: "partilha",
              text: "Expirou, foi revogado, ou o convidado não consegue chegar à tua rede. Cria um novo.",
            },
            {
              title: "Um agente é recusado",
              badge: "agentes",
              text: "Lê o `reason` da resposta. Confirma na [Sentinela](/sentinela) que o mandato está ativo, não expirou e cobre esse projeto.",
            },
            {
              title: "O correio agendado ou um lembrete não saiu",
              badge: "trabalhos agendados",
              text: "É provável que o agendador não esteja a chamar os trabalhos. Confirma `CRON_SECRET` e vê [Manter tudo a funcionar](#maintenance).",
            },
            {
              title: "A triagem diz `unavailable`",
              badge: "modelos",
              text: "Nenhum modelo respondeu. Carrega em `Testar`, em `Modelos de triagem do Atlas`, nas [Definições](/settings), para veres o erro.",
            },
          ],
        },
        {
          kind: "callout",
          tone: "teal",
          title: "As falhas são mostradas",
          text: "Se uma mudança não pôde ser gravada, há uma mensagem no sítio onde a fizeste. Se não vires nenhuma, ficou gravada.",
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "**O código de entrada não chega**: vê `ADMIN_EMAIL` no servidor e as definições de email do Supabase.",
            "**`Sem acesso` depois de entrar**: a conta ainda não tem o papel de administrador. Vê [Primeiros passos](#start).",
            "**O ponto na barra está laranja**: a ligação em tempo real caiu e está a voltar.",
            "**Um agente é recusado**: lê o `reason` e confirma o mandato dele na [Sentinela](/sentinela).",
            "**Um lembrete ou o correio agendado não saiu**: os trabalhos agendados não estão a correr.",
          ],
        },
      ],
    },
  ],
};
