/* ==========================================================================
   server.js — Gerenciador do site Forms Fitness Academia Aquática
   Node puro + SQLite pelo db.js (better-sqlite3, com node:sqlite de reserva).
   · Site:   http://localhost:5186/
   · Painel: http://localhost:5186/admin/   (senha inicial: forms-admin)
   "Publicar" regenera index.html (marcadores <!--#KEY-->), o blog
   (/blog/ + /blog/<slug>/ a partir de src/), o sitemap e o config.js.
   ========================================================================== */
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { abrirBanco, DRIVER_NOME, DRIVER_AVISO } = require("./db");
const { criarLimitador } = require("./limitador");
const { agendarBackups } = require("./backup");

const ROOT = __dirname;

/* ==========================================================================
   O .env (1.26.0) — segredo que não vai para o repositório

   Nasceu com os boletos: a chave e o Código de Acesso do Sicredi registram
   cobrança em nome da academia, e o repositório deste site é PÚBLICO. O
   arquivo mora ao lado do server.js, fora do git (.gitignore), e é lido aqui,
   antes de qualquer módulo que dependa dele.

   Formato: CHAVE=valor, uma por linha; `#` comenta. O que já está no ambiente
   (systemd `Environment=`, a suíte de provas) ganha do arquivo. `FF_ENV`
   aponta outro arquivo — é por onde as provas garantem que nenhum .env de
   desenvolvimento entre no teste.

   Não é servido pela web: estático só sai de lugar permitido (PASTAS_PUBLICAS),
   e a suíte da gestão confere `GET /.env`.
   ========================================================================== */
(() => {
  let texto;
  try { texto = fs.readFileSync(process.env.FF_ENV || path.join(ROOT, ".env"), "utf8"); } catch { return; }
  for (const linha of texto.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(linha);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
  }
})();

/* Versão do SITE/painel. Segunda casa = novidade, terceira = correção; a
   primeira não muda. Aparece no rodapé do painel, então o que se lê na tela é
   sempre o que está REALMENTE rodando no servidor. */
const APP_VERSION = "1.40.2";
/* Porta e pasta de dados vêm do ambiente, com os padrões de sempre. É o que
   deixa as provas da gestão subirem uma cópia do servidor numa porta própria e
   num banco TEMPORÁRIO — a suíte antiga roda contra o banco de desenvolvimento
   do cliente, e prova nenhuma deveria encostar no dado de ninguém. */
const PORT = Number(process.env.PORT) || 5186;
const SITE = "https://formsfitness.com";
const UPLOAD_DIR = path.join(ROOT, "assets", "img", "uploads");
const DADOS = process.env.FF_DATA ? path.resolve(process.env.FF_DATA) : path.join(ROOT, "data");
fs.mkdirSync(DADOS, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(path.join(ROOT, "blog"), { recursive: true });
/* Vídeo em pasta separada das fotos: são arquivos de outra ordem de tamanho,
   e separá-los deixa claro o que pesa no disco e no backup. */
const VIDEO_DIR = path.join(ROOT, "assets", "video");
/* ==========================================================================
   VÍDEO NA CAPA DA MATÉRIA (Feed)

   A mesma pasta do vídeo da Estrutura serve às matérias. Na LISTA a capa é uma
   imagem genérica dizendo que é vídeo — um `<video>` por cartão faria o
   navegador baixar metadados de todos ao mesmo tempo, e o cartão é só a porta
   de entrada. O vídeo toca DENTRO da matéria.
   ========================================================================== */
const CAPA_VIDEO = "/assets/img/capa-video.svg";
const absolutaNoSite = (u) => (/^https?:\/\//i.test(String(u||"")) ? String(u) : SITE + String(u||""));
const ehVideo = (u) => /\.(mp4|webm|ogv)(\?|#|$)/i.test(String(u || ""));
/* ==========================================================================
   A CAPA TIRADA DO PRÓPRIO VÍDEO (1.33.0)

   A capa genérica dizia "aqui tem vídeo" e nada mais: todos os cartões de
   vídeo do Feed ficavam iguais. Agora o painel tira um quadro do vídeo e o
   grava AO LADO dele, com o mesmo nome: abc.mp4 → abc.jpg.

   Ao lado, e não numa coluna nova: a capa pertence ao ARQUIVO, não à linha.
   O mesmo vídeo na Estrutura e numa matéria tem uma capa só, trocar o vídeo
   troca a capa sozinho, e não há migração de banco para esquecer.

   Quem tira o quadro é o NAVEGADOR de quem envia (`<video>` + `<canvas>`), e
   não o servidor: o ffmpeg não está no servidor, e instalá-lo só para isto
   seria mais um pacote a manter. Sem capa ainda, volta a genérica.
   ========================================================================== */
function capaDoVideo(url) {
  const m = /^\/assets\/video\/([A-Za-z0-9._-]+)\.(mp4|webm|ogv)$/i.exec(String(url || ""));
  if (!m) return null;
  const jpg = m[1] + ".jpg";
  return fs.existsSync(path.join(VIDEO_DIR, jpg)) ? "/assets/video/" + jpg : null;
}
fs.mkdirSync(VIDEO_DIR, { recursive: true });
/* Teto do arquivo. 120 MB dá folga para um vídeo curto em 1080p; acima disso
   o certo é hospedar no YouTube e colar o link, que o painel também aceita. */
const VIDEO_MAX = Number(process.env.VIDEO_MAX_MB || 120) * 1024 * 1024;

/* Freio contra adivinhação de senha. Vive em arquivo para sobreviver ao
   reinício — o servidor reinicia sozinho de madrugada, e uma contagem só na
   memória devolveria o orçamento inteiro ao atacante todo dia. */
const limite = criarLimitador({ arquivo: path.join(DADOS, "limites.json") });
limite.carregar();
process.on("exit", () => limite.gravar());

const db = abrirBanco(path.join(DADOS, "site.db"));
db.exec(`
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS services (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, text TEXT, sort INTEGER DEFAULT 0);
  CREATE TABLE IF NOT EXISTS portfolio (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, subtitle TEXT, image TEXT, sort INTEGER DEFAULT 0);
  CREATE TABLE IF NOT EXISTS testimonials (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, name TEXT, role TEXT, initials TEXT, sort INTEGER DEFAULT 0);
  CREATE TABLE IF NOT EXISTS team (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, role TEXT, bio TEXT, photo TEXT, sort INTEGER DEFAULT 0);
  CREATE TABLE IF NOT EXISTS posts (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, slug TEXT NOT NULL UNIQUE,
    excerpt TEXT, content TEXT, image TEXT, date TEXT, sort INTEGER DEFAULT 0);

  -- Contador de acessos do site público. O IP NUNCA é gravado em claro:
  -- guardamos só o hash (LGPD — dado pseudonimizado, não reversível na prática).
  CREATE TABLE IF NOT EXISTS visits (id INTEGER PRIMARY KEY AUTOINCREMENT,
    ip_hash TEXT NOT NULL, path TEXT, referrer TEXT, ua TEXT, day TEXT NOT NULL, ts INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS idx_visits_ip_ts ON visits(ip_hash, ts);
  CREATE INDEX IF NOT EXISTS idx_visits_day ON visits(day);
  CREATE INDEX IF NOT EXISTS idx_visits_ts ON visits(ts);
`);

// (1.34.0) as fotos e vídeos além da capa, para o carrossel do Feed (JSON)
try { db.exec("ALTER TABLE posts ADD COLUMN midias TEXT"); } catch {}

const sha = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");

/* ==========================================================================
   SENHA DO PAINEL

   Era SHA-256 puro. O problema não é o algoritmo ser fraco em si — é ser
   RÁPIDO e SEM SAL: uma placa de vídeo testa bilhões por segundo, e como não
   há sal, o hash de uma senha comum já está em tabela pronta na internet. Quem
   pusesse a mão no data/site.db teria a senha em minutos.

   O scrypt é deliberadamente lento e usa MEMÓRIA, o que anula o ganho da placa
   de vídeo, e cada senha tem o seu sal — dois cadastros com a mesma senha
   geram hashes diferentes.

   MIGRAÇÃO SEM PEDIR NADA A NINGUÉM: o hash antigo continua sendo aceito UMA
   vez; ao acertar a senha, ela é regravada em scrypt. Ninguém precisa
   redefinir nada e o formato velho some no primeiro acesso.
   ========================================================================== */
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };
function hashSenha(senha) {
  const salt = crypto.randomBytes(16);
  const dk = crypto.scryptSync(String(senha), salt, SCRYPT.keylen, SCRYPT);
  /* O "$" separa os campos — é ele que permite reler os parâmetros na hora de
     conferir, e é por "scrypt$" que se reconhece o formato novo. */
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("hex")}$${dk.toString("hex")}`;
}
const iguais = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b);
function confereSenha(senha, guardado) {
  if (!guardado) return false;
  if (!guardado.startsWith("scrypt$")) return sha(senha) === guardado;   // formato antigo
  const [, N, r, p, saltHex, dkHex] = guardado.split("$");
  const dk = crypto.scryptSync(String(senha), Buffer.from(saltHex, "hex"), dkHex.length / 2, { N: +N, r: +r, p: +p });
  return iguais(Buffer.from(dkHex, "hex"), dk);
}
/* Hash descartável para gastar o MESMO tempo quando a senha está errada.
   Sem isto, "senha errada" responde em 1ms e "senha certa" em ~200ms — e essa
   diferença, medida no relógio, entrega quando alguém acertou. */
const HASH_ISCA = hashSenha(crypto.randomBytes(16).toString("hex"));

/* A TRAVA DE FORÇA BRUTA mudou de casa: está em `limitador.js`, que além do
   balde por IP tem o balde por CONTA (o que barra o ataque distribuído),
   espera crescente entre erros e contagem que sobrevive ao reinício. O que
   ficou aqui é só a leitura do IP, que o limitador recebe pronta.

   O IP REAL de quem está pedindo.

   Atrás do nginx o socket é sempre 127.0.0.1, então o IP verdadeiro precisa
   chegar por cabeçalho. Só que cabeçalho é texto que o CLIENTE também
   escreve. O nginx monta `X-Forwarded-For: <o que o cliente mandou>, <IP
   real>` — ele ACRESCENTA no fim, não substitui. Ler o PRIMEIRO item da lista,
   como estava aqui, é ler exatamente o que o visitante digitou.

   Na prática isso anulava a trava de força bruta: bastava mandar um
   X-Forwarded-For diferente a cada tentativa para nenhuma "contar" duas vezes
   no mesmo IP, e a senha podia ser tentada infinitas vezes.

   Duas correções: o cabeçalho só é aceito quando a conexão de fato veio do
   nginx local, e usamos o X-Real-IP — que o nginx SOBRESCREVE — ou, na falta
   dele, o ÚLTIMO item da lista, o único que o nginx escreveu. */
const DO_PROXY = /^(?:::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/;
function ipDoCliente(req) {
  const direto = String(req.socket.remoteAddress || "");
  if (!DO_PROXY.test(direto)) return direto;                      // conexão direta: só o socket vale
  const real = String(req.headers["x-real-ip"] || "").trim();
  if (real) return real;
  const lista = String(req.headers["x-forwarded-for"] || "").split(",").map((s) => s.trim()).filter(Boolean);
  return lista.length ? lista[lista.length - 1] : direto;
}
const getS = (k) => db.prepare("SELECT value FROM settings WHERE key=?").get(k)?.value;
const setS = (k, v) => db.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(k, String(v));
const slug = (s) => String(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/* ==========================================================================
   CONTADOR DE ACESSOS — só visitas humanas ao site público.

   Um mesmo IP conta 1 vez por janela de VISIT_WINDOW_MIN minutos; passada a
   janela volta a contar, porque aí é uma VISITA nova, não um clique a mais.
   IPs diferentes contam sempre. Nada disso aparece no site — só na tela
   Acessos do painel, que exige sessão.
   ========================================================================== */
const VISIT_WINDOW_MIN = 30;
/* Sal guardado no banco: sem ele, o hash de um IPv4 seria quebrável por
   força bruta em minutos (só existem 4 bilhões de endereços, e testar todos
   é trivial). Com um sal aleatório POR INSTALAÇÃO, deixa de ser — e é o que
   torna o dado pseudonimizado de verdade, e não só de fachada. */
if (!getS("visit_salt")) setS("visit_salt", crypto.randomBytes(24).toString("hex"));
const VISIT_SALT = getS("visit_salt");

/* Robô não é visita. Sem esta lista, o número que o cliente vê seria em boa
   parte o Google e os pré-visualizadores de link do WhatsApp. */
const BOT_RE = /bot|crawler|spider|crawling|slurp|bingpreview|facebookexternalhit|whatsapp|telegram|preview|monitor|uptime|curl|wget|python-requests|axios|headless|lighthouse|pagespeed|semrush|ahrefs|mj12|dotbot|petalbot|gptbot|ccbot|claudebot|perplexity/i;

function trackVisit(req, pathname) {
  try {
    if (req.method !== "GET") return;
    const ua = String(req.headers["user-agent"] || "");
    if (!ua || BOT_RE.test(ua)) return;                 // robôs não são visita
    if (req.headers["sec-fetch-dest"] === "iframe") return;

    const ipHash = sha(VISIT_SALT + ipDoCliente(req));
    const agora = Date.now();
    const ultima = db.prepare("SELECT ts FROM visits WHERE ip_hash=? ORDER BY ts DESC LIMIT 1").get(ipHash);
    if (ultima && agora - Number(ultima.ts) < VISIT_WINDOW_MIN * 60_000) return;  // ainda na mesma visita

    const ref = String(req.headers.referer || "");
    db.prepare("INSERT INTO visits(ip_hash,path,referrer,ua,day,ts) VALUES(?,?,?,?,?,?)")
      .run(ipHash, pathname.slice(0, 300),
        /* Referência de dentro de casa não é "origem": contá-la encheria a
           lista com o próprio site e esconderia de onde a visita veio. */
        ref.includes("formsfitness.com") || ref.includes("localhost") ? "" : ref.slice(0, 300),
        ua.slice(0, 300), new Date(agora).toISOString().slice(0, 10), agora);
  } catch { /* medir acesso NUNCA pode derrubar a entrega da página */ }
}

function statsAcessos() {
  const hoje = new Date().toISOString().slice(0, 10);
  const desde = (dias) => Date.now() - dias * 86_400_000;
  const num = (sql, ...p) => Number(db.prepare(sql).get(...p)?.n || 0);
  return {
    total: num("SELECT COUNT(*) n FROM visits"),
    hoje: num("SELECT COUNT(*) n FROM visits WHERE day=?", hoje),
    semana: num("SELECT COUNT(*) n FROM visits WHERE ts>=?", desde(7)),
    mes: num("SELECT COUNT(*) n FROM visits WHERE ts>=?", desde(30)),
    visitantes: num("SELECT COUNT(DISTINCT ip_hash) n FROM visits"),
    visitantesMes: num("SELECT COUNT(DISTINCT ip_hash) n FROM visits WHERE ts>=?", desde(30)),
    porDia: db.prepare("SELECT day, COUNT(*) total FROM visits WHERE ts>=? GROUP BY day ORDER BY day").all(desde(30)),
    topPaginas: db.prepare("SELECT path, COUNT(*) total FROM visits GROUP BY path ORDER BY total DESC LIMIT 12").all(),
    origens: db.prepare("SELECT referrer, COUNT(*) total FROM visits WHERE referrer<>'' GROUP BY referrer ORDER BY total DESC LIMIT 8").all(),
    janelaMin: VISIT_WINDOW_MIN,
  };
}

/* ------------------------------- Seed ------------------------------------ */
function seed() {
  /* As chaves do modo manutenção ficam FORA do if de baixo: o site já existe e
     já tem hero_title, então um seed que só roda na primeira instalação nunca
     as criaria. Sem elas, o painel abriria a tela sem valor nenhum. */
  if (getS("manutencao") === undefined) setS("manutencao", "0");
  if (getS("manutencao_titulo") === undefined) setS("manutencao_titulo", "Estamos atualizando o site");
  if (getS("manutencao_texto") === undefined) setS("manutencao_texto", "Volte em instantes.");
  /* Mesma razão das de cima: num banco que já existe, um seed com guarda
     nunca criaria estas chaves, e o painel abriria a tela sem campo. */
  if (getS("endereco") === undefined) setS("endereco", "Caruaru-PE");
  /* Vazio = o cartão monta a busca pelo próprio endereço. Preencher só é
     preciso para apontar à ficha do negócio no Maps (com foto e avaliações). */
  if (getS("maps_url") === undefined) setS("maps_url", "");

  /* SELO DE AVALIAÇÃO DO GOOGLE — o mesmo padrão do BemEstar.
     Dizer de onde vêm os depoimentos, e deixar clicar para conferir, é o que
     separa avaliação de frase escrita pela própria empresa.

     Nota e total NASCEM VAZIOS de propósito: são números que só o cliente
     sabe, e chutar aqui seria publicar uma afirmação sobre reputação que
     ninguém apurou. Sem eles, o selo mostra só a origem e o link — sem
     inventar número nenhum. */
  if (getS("google_url") === undefined)
    setS("google_url", "https://www.google.com/search?q=Forms+Fitness+Caruaru");
  if (getS("google_nota") === undefined) setS("google_nota", "");
  if (getS("google_total") === undefined) setS("google_total", "");
  /* Cabeçalhos de seção e rodapé, agora editáveis. Mesma razão das de cima:
     um seed com guarda não alcança banco que já existe. */
  const PADROES = {
    sec_serv_rotulo: "Modalidades",
    sec_serv_titulo: "Uma piscina, <em>mil objetivos</em>",
    sec_serv_sub: "Da primeira braçada do bebê à aprovação no concurso: aqui tem turma, horário e professor para o seu momento.",
    sec_estr_rotulo: "Estrutura",
    sec_estr_titulo: "Um espaço feito para <em>evoluir</em>",
    sec_estr_sub: "Piscina tratada, raias completas, vestiários e ambiente climatizado para treinar o ano inteiro.",
    estrutura_video: "",
    sec_taf_rotulo: "Preparação TAF",
    sec_taf_titulo: "Vai encarar o TAF? Treine com <em>quem mais aprova</em>.",
    sec_taf_lead: "PM, Bombeiros, Forças Armadas: cada edital tem sua prova — e nós temos o treino certo para ela. Técnica para economizar energia, ritmo de prova e simulados reais.",
    sec_taf_botao: "Começar minha preparação",
    /* (1.27.0) Cabeçalho da seção Contato. Ficou de fora quando as outras
       seções viraram campos, e era a única cujo texto muda com a campanha do
       mês ("matrícula aberta", "turma de férias") — ou
       seja, justamente a que o cliente mais precisa mexer sozinho. */
    sec_contato_rotulo: "Contato",
    sec_contato_titulo: "Bora <em>cair na água</em>?",
    sec_contato_sub: "Tire suas dúvidas sobre turmas, horários e matrícula — a gente responde pelo WhatsApp.",
    taf_itens: JSON.stringify([
      "Simulado no formato do seu edital",
      "Correção técnica dos 4 nados",
      "Planilha de evolução semanal",
      "Centenas de aprovados em 33 anos",
    ]),
    footer_dias: "Seg. a sáb. · horários de turma<br>consulte a grade pelo WhatsApp",
  };
  for (const [k, v] of Object.entries(PADROES)) if (getS(k) === undefined) setS(k, v);
  if (getS("hero_title")) return;
  const S = {
    admin_password_hash: hashSenha("forms-admin"),
    hero_badge: "🏊 33 anos formando nadadores em Caruaru-PE",
    hero_title: "Mergulhe na academia aquática que é <em>referência</em> há 33 anos.",
    hero_lead: "Natação para todas as idades, hidroginástica e a preparação TAF que mais aprova na região. Estrutura completa, professores experientes e água na temperatura certa para você evoluir.",
    stats: JSON.stringify([
      { num: "33", label: "anos de história" }, { num: "10mil+", label: "alunos formados" },
      { num: "TAF", label: "referência em aprovação" }, { num: "0–99", label: "anos: todas as idades" },
    ]),
    about_title: "Uma escola de natação com história — e resultados.",
    about_lead: "Desde 1993 a Forms Fitness ensina Caruaru a nadar. São gerações de alunos que aprenderam a primeira braçada, venceram o medo da água, se prepararam para concursos e subiram ao pódio com a gente.",
    about_bullets: JSON.stringify([
      "33 anos de experiência comprovada",
      "Professores formados e atualizados",
      "Turmas por nível e idade — do bebê ao master",
      "Aprovações em TAF de todas as corporações",
    ]),
    whatsapp: "5500000000000",
    whatsapp_display: "(87) 00000-0000",
    contact_email: "contato@formsfitness.com",
    instagram: "formsfitnessacademiaaquatica",
    footer_tagline: "Academia aquática em Caruaru-PE: natação infantil e adulta, hidroginástica e preparação TAF. 33 anos formando nadadores.",
  };
  for (const [k, v] of Object.entries(S)) setS(k, v);

  [["Natação Infantil", "Do primeiro contato com a água à técnica dos quatro nados. Turmas por faixa etária, com professores especializados e muito incentivo."],
   ["Natação Adulto", "Aprenda a nadar em qualquer idade ou aperfeiçoe sua técnica — turmas por nível, do iniciante ao avançado."],
   ["Preparação TAF", "Treinamento específico para o Teste de Aptidão Física de concursos: técnica, resistência e estratégia de prova. Somos referência em aprovação."],
   ["Hidroginástica", "Condicionamento, força e alegria — aulas dinâmicas de baixo impacto, perfeitas para todas as idades e articulações."],
   ["Exames de Pele", "Avaliação dermatológica periódica para a segurança de todos os alunos — praticidade dentro da própria academia."],
   ["Treinamento para Provas", "Do circuito escolar às travessias: planilhas, acompanhamento e a experiência de quem já formou campeões."]]
    .forEach((s, i) => db.prepare("INSERT INTO services(title,text,sort) VALUES(?,?,?)").run(s[0], s[1], i));

  [["Piscina semiolímpica", "Raias completas · água tratada", "https://images.unsplash.com/photo-1519315901367-f34ff9154487?auto=format&fit=crop&w=700&q=70"],
   ["Aulas em raia", "Técnica dos 4 nados", "https://images.unsplash.com/photo-1530549387789-4c1017266635?auto=format&fit=crop&w=700&q=70"],
   ["Treino de velocidade", "Preparação para provas e TAF", "https://images.unsplash.com/photo-1560090995-01632a28895b?auto=format&fit=crop&w=700&q=70"],
   ["Hidroginástica", "Turmas animadas todo dia", "https://images.unsplash.com/photo-1575052814086-f385e2e2ad1b?auto=format&fit=crop&w=700&q=70"],
   ["Vista da piscina", "Estrutura pensada para o aluno", "https://images.unsplash.com/photo-1519311965067-36d3e5f33d39?auto=format&fit=crop&w=700&q=70"],
   ["Nado livre", "Horários para treinar no seu ritmo", "https://images.unsplash.com/photo-1438029071396-1e831a7fa6d8?auto=format&fit=crop&w=700&q=70"]]
    .forEach((w, i) => db.prepare("INSERT INTO portfolio(title,subtitle,image,sort) VALUES(?,?,?,?)").run(w[0], w[1], w[2], i));

  /* Avaliações REAIS do Google, copiadas palavra por palavra. Ficam na semente
     porque o deploy não leva o banco: o banco de produção nasce daqui. Trocar
     este texto é reescrever o que um cliente escreveu — mexa só pelo painel.

     O "★ 5,0" é a NOTA de cada avaliação, confirmada pelo cliente em 03/08/2026.
     O Google bloqueia leitura automática da página de avaliações, então esse
     número não foi lido daqui — se um dia mudar, muda pelo painel. */
  [["Um espaço amplo, água sempre tratada, professores atenciosos e uma boa localização. Falo porque sou aluna veterana a mais de 2 décadas. Amoooo!", "Rosangela Nascimento", "Avaliação no Google ★ 5,0", "RN"],
   ["Lugar lindo, limpo, aconchegante e um time de originais super competente. Recomendo de olhos fechados", "Fernanda Alves", "Avaliação no Google ★ 5,0", "FA"],
   ["Lugar de descontração, amizade, respeito e o melhor proporciona saúde física e mental, professores dedicados", "Lucia Fatma", "Avaliação no Google ★ 5,0", "LF"]]
    .forEach((d, i) => db.prepare("INSERT INTO testimonials(text,name,role,initials,sort) VALUES(?,?,?,?,?)").run(d[0], d[1], d[2], d[3], i));

  [["Prof. Ricardo Forms", "Fundador · Natação e TAF", "33 anos formando nadadores e aprovados. Especialista em preparação física para concursos e técnica de nado.", "https://images.unsplash.com/photo-1594381898411-846e7d193883?auto=format&fit=crop&w=600&q=75"],
   ["Profa. Juliana Melo", "Natação infantil", "Especialista em pedagogia aquática: transforma o medo da água em diversão desde os primeiros meses de vida.", "https://images.unsplash.com/photo-1571731956672-f2b94d7dd0cb?auto=format&fit=crop&w=600&q=75"],
   ["Prof. André Lima", "Hidroginástica e condicionamento", "Educador físico com foco em saúde e longevidade. Comanda as turmas mais animadas da academia.", "https://images.unsplash.com/photo-1521805103424-d8f8430e8933?auto=format&fit=crop&w=600&q=75"]]
    .forEach((m, i) => db.prepare("INSERT INTO team(name,role,bio,photo,sort) VALUES(?,?,?,?,?)").run(m[0], m[1], m[2], m[3], i));

  [["Como funciona o TAF e como se preparar para ser aprovado",
    "Entenda as etapas do Teste de Aptidão Física dos principais concursos e veja por que a natação é decisiva na sua aprovação.",
    "O Teste de Aptidão Física (TAF) é uma das etapas mais temidas dos concursos públicos de PM, Bombeiros e Forças Armadas — e a natação costuma ser o divisor de águas entre aprovados e reprovados.\n\nNa maioria das corporações, o candidato precisa nadar uma distância mínima em tempo determinado, além de provas de corrida, barra e abdominal. Quem chega sem técnica gasta o dobro de energia e não completa a prova.\n\nNa Forms Fitness, o treinamento TAF é específico: simulamos a prova real, corrigimos a técnica de nado para economizar energia e montamos a estratégia de ritmo ideal para o seu edital. São 33 anos de experiência e centenas de aprovados.\n\nQuer se preparar com quem mais aprova na região? Fale com a gente e agende uma avaliação.",
    "https://images.unsplash.com/photo-1560090995-01632a28895b?auto=format&fit=crop&w=900&q=70", "2026-07-10"],
   ["5 benefícios da natação infantil que vão além da água",
    "Coordenação, disciplina, segurança e muito mais: veja o que a natação desenvolve nas crianças desde cedo.",
    "A natação é um dos esportes mais completos para o desenvolvimento infantil — e os benefícios vão muito além de aprender a nadar.\n\n1. Segurança: criança que nada tem autonomia e reduz drasticamente o risco de afogamento.\n\n2. Coordenação motora: os movimentos simétricos dos nados desenvolvem lateralidade e consciência corporal.\n\n3. Saúde respiratória: o controle de respiração fortalece o sistema cardiorrespiratório e ajuda crianças com asma.\n\n4. Disciplina e rotina: horários, sequências e metas ensinam responsabilidade de forma leve.\n\n5. Socialização: as turmas criam amizades e senso de equipe desde cedo.\n\nNa Forms Fitness as turmas são divididas por faixa etária e nível, com professores especializados em pedagogia aquática. Venha conhecer a academia!",
    "https://images.unsplash.com/photo-1600965962361-9035dbfd1c50?auto=format&fit=crop&w=900&q=70", "2026-07-03"],
   ["Hidroginástica: o treino de baixo impacto que cabe em qualquer idade",
    "Força, condicionamento e zero impacto nas articulações — conheça a modalidade queridinha da academia.",
    "A hidroginástica é a prova de que treino sério pode (e deve) ser divertido. Dentro da água, o corpo fica mais leve: os exercícios fortalecem músculos e melhoram o condicionamento sem sobrecarregar joelhos e coluna.\n\nPor isso a modalidade é indicada para todas as idades — de jovens em recuperação de lesão a alunos na melhor idade que querem disposição para o dia a dia.\n\nOs benefícios aparecem rápido: mais fôlego, mais força, menos dores e uma turma que vira família.\n\nAs aulas na Forms Fitness acontecem em vários horários, sempre com professor dentro d'água e música para animar. Venha conhecer a academia!",
    "https://images.unsplash.com/photo-1575052814086-f385e2e2ad1b?auto=format&fit=crop&w=900&q=70", "2026-06-24"]]
    .forEach((p, i) => db.prepare("INSERT INTO posts(title,slug,excerpt,content,image,date,sort) VALUES(?,?,?,?,?,?,?)")
      .run(p[0], slug(p[0]), p[1], p[2], p[3], p[4], i));

  console.log("· Banco inicializado. Senha do painel: forms-admin");
}
seed();
// migração leve: garante chaves novas em bancos já existentes
if (!getS("cnpj")) setS("cnpj", "00.000.000/0001-00");

/* A gestão da academia (gestao/) instala as tabelas dela mais abaixo, logo
   antes de montar as rotas — DEPOIS dos comandos de linha (--publicar,
   --backup). Ver o porquê lá. */

/* ------------------------------ Sessões ---------------------------------- */
/* A sessão guarda o INSTANTE do último uso, não só a existência do cookie.
   Sem prazo, um cookie copiado de um computador emprestado abriria o painel
   meses depois. Doze horas cobrem um dia de trabalho e o relógio reinicia a
   cada acesso — quem está usando não é interrompido. */
const SESSAO_HORAS = 12;
/* Desde a 1.20 a sessão guarda QUEM entrou, e não só que alguém entrou: o
   histórico de contratos registra quem gerou cada um, e isso só é verdade se
   cada pessoa tiver a sua conta.

   (1.39.0) AS SESSÕES MORAM NO BANCO, e não mais num Map na memória. A
   academia deixa a tela de Alunos aberta o dia inteiro, esperando matrícula;
   com o Map, TODA entrega (push na main reinicia o serviço) apagava todas as
   sessões, e o painel aberto ficava desenhado, mas recusando cada clique — o
   "travou e não deixa mexer em nada". Agora reiniciar não desloga ninguém.

   Guarda o HASH do cookie, nunca o cookie: quem lesse uma cópia do banco (um
   backup, por exemplo) não ganharia sessão nenhuma com isso.

   A tabela nasce em `prepararSessoes()`, chamada junto da instalação da
   gestão — depois dos comandos de linha, que não escrevem no banco (1.24.1). */
const hashSid = (t) => crypto.createHash("sha256").update(String(t)).digest("hex");
let sessoesProntas = false;
function prepararSessoes() {
  db.exec(`CREATE TABLE IF NOT EXISTS sessoes (
    hash TEXT PRIMARY KEY, uid INTEGER NOT NULL, visto INTEGER NOT NULL)`);
  sessoesProntas = true;
}
/* `visto` é gravado no máximo uma vez por minuto: o painel faz vários pedidos
   por clique, e um UPDATE em cada um seria escrita no disco à toa. Um minuto
   de folga num prazo de doze horas não muda nada. */
const GRAVAR_VISTO_MS = 60_000;
const sessaoDe = (t) => db.prepare("SELECT uid, visto FROM sessoes WHERE hash=?").get(hashSid(t));
const criarSessao = (t, uid) =>
  db.prepare("INSERT OR REPLACE INTO sessoes (hash, uid, visto) VALUES (?,?,?)").run(hashSid(t), uid, Date.now());
const apagarSessao = (t) => db.prepare("DELETE FROM sessoes WHERE hash=?").run(hashSid(t));
const tokenDe = (req) => (/(?:^|;\s*)sid=([a-f0-9]+)/.exec(req.headers.cookie || "") || [])[1] || null;
/* Devolve o USUÁRIO da sessão (ou null). Quem só precisa de sim/não continua
   usando como antes — objeto é verdadeiro, null é falso. */
const authed = (req, { renovar = true } = {}) => {
  const t = tokenDe(req);
  if (!t || !sessoesProntas) return null;
  const s = sessaoDe(t);
  if (!s) return null;
  if (Date.now() - s.visto > SESSAO_HORAS * 3600_000) { apagarSessao(t); return null; }
  /* O usuário é relido do banco a cada pedido: desativar alguém na tela de
     Usuários tira o acesso na hora, e não quando a sessão dele vencer. */
  const u = db.prepare("SELECT id, nome, login, admin, ativo FROM usuarios WHERE id=?").get(s.uid);
  if (!u || !u.ativo) { apagarSessao(t); return null; }
  /* (1.31.0) `renovar:false` é a conferência do AVISO EM TEMPO REAL: ele
     confere a sessão a cada aviso e a cada batida, mas não pode renová-la —
     senão um painel esquecido aberto manteria a sessão viva para sempre. */
  if (renovar && Date.now() - s.visto > GRAVAR_VISTO_MS)
    db.prepare("UPDATE sessoes SET visto=? WHERE hash=?").run(Date.now(), hashSid(t));
  return u;
};
const derrubarSessoes = (uid, exceto) => {
  db.prepare("DELETE FROM sessoes WHERE uid=? AND hash<>?").run(uid, exceto ? hashSid(exceto) : "");
};
/* O cookie acompanha a sessão (1.39.0). Até a 1.38 ele saía UMA vez, no login,
   com Max-Age de 12 h: o servidor renovava a sessão a cada uso, mas o
   NAVEGADOR jogava o cookie fora 12 h depois de entrar — quem entrava às 7h
   e usava o dia todo era deslogado às 19h, no meio do trabalho. */
const cookieSessao = (t, req) =>
  `sid=${t}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSAO_HORAS * 3600}`
  + (req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "");
setInterval(() => {
  if (sessoesProntas) db.prepare("DELETE FROM sessoes WHERE visto < ?").run(Date.now() - SESSAO_HORAS * 3600_000);
}, 30 * 60_000).unref();

/* ==========================================================================
   CSP DO PAINEL

   Segunda linha de defesa: mesmo que um texto vindo do banco escape do escape
   do HTML, o navegador recusa script de outra origem, <object>/<embed> e a
   página dentro de um iframe alheio. `unsafe-inline` é necessário porque o
   painel usa <script> e style inline; `connect-src 'self'` impede que qualquer
   coisa injetada mande dados para fora.

   O SITE PÚBLICO segue sem CSP de propósito: ele usa estilo inline, imagens do
   Unsplash e fontes do Google, e uma política mal calibrada quebraria a página.
   Lá não há sessão nem dado sensível.
   ========================================================================== */
const CSP_PAINEL = "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; " +
  "form-action 'self'; img-src 'self' data: https:; " +
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
  "font-src 'self' https://fonts.gstatic.com; script-src 'self' 'unsafe-inline'; connect-src 'self'";

/* ------------------------------ Publicar --------------------------------- */
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");


/* ==========================================================================
   TEXTO FORMATADO DO PAINEL

   O painel ganhou um editor com negrito, listas e links, e o que ele grava é
   HTML. Isso significa que o site passa a IMPRIMIR marcação vinda do banco —
   e é aí que mora o risco: um texto colado de fora traria script, iframe e
   estilo junto, e o site é público.

   A regra é LISTA DE PERMITIDOS. Só o que está aqui passa; o resto vira texto.
   Lista de proibidos sempre esquece alguma coisa, e a que esquecer é a que vai
   ser usada.

   `href` é o único atributo aceito, e só em <a>, com o esquema conferido:
   `javascript:` num link é execução de código com a cara de um link comum.
   ========================================================================== */
/* Com o botão "</>" dá para escrever marcação à mão, e uma tag que não estivesse
   nesta lista sumiria calada — a pessoa salvaria a tabela e ela simplesmente não
   apareceria no site. Por isso a lista cobre também o que se escreve à mão.
   Todas as adições são INERTES: não executam nada e ficam sem atributo nenhum,
   porque htmlLimpo só preserva o href do <a>. Continuam de fora img (sem src
   sobra uma tag vazia — foto é pelo campo de imagem) e tudo que roda código. */
const TAGS_SITE = new Set(["p", "br", "b", "strong", "i", "em", "u", "s", "ul", "ol", "li",
  "h2", "h3", "h4", "blockquote", "a", "span", "div", "hr", "sub", "sup", "code", "pre",
  "table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption"]);
const LINK_SEGURO = /^(https?:\/\/|mailto:|tel:|\/|#)/i;

function htmlLimpo(valor) {
  if (valor === null || valor === undefined) return valor;
  let s = String(valor);
  if (!s.includes("<")) return s;                     // texto puro: nada a fazer

  /* Fora antes de tudo: o conteúdo destas some junto com a tag. Remover só a
     tag deixaria o código do script solto como texto visível na página. */
  s = s.replace(/<(script|style|iframe|object|embed|form|link|meta|base|svg|math)\b[\s\S]*?<\/\1\s*>/gi, "");
  s = s.replace(/<(script|style|iframe|object|embed|form|link|meta|base|svg|math)\b[^>]*\/?>/gi, "");
  s = s.replace(/<!--[\s\S]*?-->/g, "");

  return s.replace(/<\/?([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>/g, (tag, nome, attrs) => {
    const n = nome.toLowerCase();
    if (!TAGS_SITE.has(n)) return "";                 // descarta a tag, mantém o texto
    if (tag.startsWith("</")) return `</${n}>`;
    if (n === "br") return "<br>";
    if (n === "a") {
      const m = /\bhref\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs || "");
      const href = m ? (m[2] ?? m[3] ?? m[4] ?? "").trim() : "";
      if (!href || !LINK_SEGURO.test(href)) return "<a>";
      const externo = /^https?:\/\//i.test(href);
      return `<a href="${esc(href)}"${externo ? ' target="_blank" rel="noopener"' : ""}>`;
    }
    return `<${n}>`;                                   // todo o resto sem atributo
  });
}

/* Quais campos aceitam formatação. Fora daqui, o texto é gravado como veio.

   Os RESUMOS (`posts.excerpt`, `services.text`) ficam de propósito de fora:
   eles viram a descrição do Google e o JSON-LD, onde uma tag aparece crua no
   resultado de busca. O endereço também — entra no JSON-LD da clínica. */
const CAMPOS_RICOS = {
  posts: ["content"],
  services: ["text"],
  testimonials: ["text"],
  team: ["bio"],
};
function limparRicos(tabela, obj) {
  for (const c of CAMPOS_RICOS[tabela] || []) if (c in obj) obj[c] = htmlLimpo(obj[c]);
  return obj;
}

/* Um bloco de texto do painel, pronto para entrar na página.

   Convive com os dois formatos porque o conteúdo antigo é TEXTO PURO com
   parágrafos separados por linha em branco — e continua sendo, até alguém
   reabrir aquele texto no editor. Sem esta ponte, todo o conteúdo já
   publicado viraria um parágrafo só na primeira publicação depois desta
   versão. */
function blocoTexto(valor) {
  const s = String(valor || "").trim();
  if (!s) return "";
  if (/<(p|br|ul|ol|li|h2|h3|h4|blockquote|div|strong|b|em|i|a)\b/i.test(s)) return htmlLimpo(s);
  return s.split(/\n{2,}/).map((par) => `<p>${esc(par.trim()).replace(/\n/g, "<br>")}</p>`).join("\n        ");
}

/* Irmão do `blocoTexto` para campo de UMA LINHA — o depoimento, que entra
   entre as aspas curvas do cartão. Aceita a mesma formatação (negrito,
   itálico, link), mas achata parágrafo e lista em quebra de linha: um <p> ali
   empurraria as aspas para uma linha só delas.

   Texto puro antigo continua sendo ESCAPADO, como sempre foi — é texto, não
   marcação. Só quem tem tag é tratado como HTML, e ainda assim passa pelo
   filtro. */
function linhaTexto(valor) {
  const s = String(valor || "").trim();
  if (!s) return "";
  if (/<[a-z]/i.test(s)) return linhaUnica(htmlLimpo(s));
  return esc(s).replace(/\n+/g, "<br>");
}

/* ==========================================================================
   TAMANHO REAL DA IMAGEM

   O `width`/`height` do <img> não muda o tamanho na tela (quem manda é o CSS):
   ele diz ao navegador a PROPORÇÃO, para reservar o espaço certo antes de a
   imagem carregar. Sem isso a página dá um pulo quando ela chega — e o número
   errado é pior que nenhum, porque reserva um retângulo deitado para uma foto
   em pé.

   A capa da matéria vinha com `width="900" height="500"` fixos no template. A
   clínica sobe foto de WhatsApp, que quase sempre está EM PÉ: o navegador
   reservava paisagem e o CSS recortava o resto.

   Lê direto do cabeçalho do arquivo, sem biblioteca: são os primeiros bytes de
   cada formato. Só vale para os nossos uploads — imagem de fora (Unsplash) é
   uma URL, e buscá-la aqui deixaria a publicação dependendo da internet. Nesse
   caso não declaramos nada, e o CSS acerta a proporção quando a imagem chega.
   ========================================================================== */
function medirImagem(url) {
  /* A capa de vídeo (1.33.0) mora na pasta do vídeo, não na de uploads. */
  const m = /^\/assets\/img\/uploads\/([A-Za-z0-9._-]+)$/.exec(String(url || ""));
  const c = /^\/assets\/video\/([A-Za-z0-9._-]+\.jpg)$/.exec(String(url || ""));
  if (!m && !c) return null;
  const arq = m ? path.join(UPLOAD_DIR, m[1]) : path.join(VIDEO_DIR, c[1]);
  let b;
  try { b = fs.readFileSync(arq); } catch { return null; }

  // PNG: largura e altura em big-endian logo depois do IHDR
  if (b.length > 24 && b.toString("hex", 0, 8) === "89504e470d0a1a0a")
    return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };

  // GIF: little-endian, no cabeçalho
  if (b.length > 10 && (b.toString("ascii", 0, 6) === "GIF87a" || b.toString("ascii", 0, 6) === "GIF89a"))
    return { w: b.readUInt16LE(6), h: b.readUInt16LE(8) };

  // WEBP (VP8 simples, VP8L sem perdas e VP8X estendido guardam em lugares diferentes)
  if (b.length > 30 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") {
    const tipo = b.toString("ascii", 12, 16);
    if (tipo === "VP8 ") return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
    if (tipo === "VP8L") {
      const n = b.readUInt32LE(21);
      return { w: (n & 0x3fff) + 1, h: ((n >> 14) & 0x3fff) + 1 };
    }
    if (tipo === "VP8X") return { w: (b.readUIntLE(24, 3) & 0xffffff) + 1, h: (b.readUIntLE(27, 3) & 0xffffff) + 1 };
  }

  // JPEG: percorre os segmentos até achar o "start of frame", que carrega o tamanho
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }                 // ressincroniza em byte de preenchimento
      const marca = b[i + 1];
      if (marca === 0xd8 || marca === 0x01 || (marca >= 0xd0 && marca <= 0xd7)) { i += 2; continue; }
      const tam = b.readUInt16BE(i + 2);
      /* SOF0..SOF15, menos DHT (c4), JPG (c8) e DAC (cc), que não são frames.
         É onde moram altura e largura — nesta ordem. */
      if (marca >= 0xc0 && marca <= 0xcf && marca !== 0xc4 && marca !== 0xc8 && marca !== 0xcc)
        return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
      if (tam < 2) break;                                    // tamanho inválido: para em vez de girar
      i += 2 + tam;
    }
  }
  return null;
}

/* Os atributos prontos para entrar no <img>, ou vazio se não dá para saber. */
/* ==========================================================================
   IMAGEM EM WEBP QUANDO O SERVIDOR DELA SABE ENTREGAR

   As fotos do site vêm em maioria do Unsplash, e o CDN deles converte na hora
   por parâmetro. `auto=format` já negocia WebP com navegadores que o aceitam,
   mas rastreadores (e o próprio Sentinela) pedem sem o cabeçalho Accept e
   recebem JPEG — `fm=webp` torna a resposta WebP SEMPRE. Em 2026 não existe
   navegador relevante sem WebP, então o fallback perdido não perde ninguém.

   Só mexe em URL do Unsplash: upload local e outros hosts passam intactos —
   inventar parâmetro em CDN desconhecido é como se quebra imagem em silêncio.
   ========================================================================== */
function urlOtimizada(u) {
  const url = String(u || "");
  if (!url.includes("images.unsplash.com")) return url;
  if (/[?&]fm=/.test(url)) return url;
  return url + (url.includes("?") ? "&" : "?") + "fm=webp";
}

function medidasDoImg(url) {
  const d = medirImagem(url);
  return d && d.w && d.h ? ` width="${d.w}" height="${d.h}"` : "";
}


const dateBR = (iso) => { const [y, m, d] = String(iso || "").split("-"); return d ? `${d}/${m}/${y}` : iso || ""; };
const ICONS = [
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="16.5" cy="6.5" r="2.2"/><path d="m4 13 4.5-3.5L14 12l4-2.5"/><path d="M2 18c1.7 1.4 3.3 1.4 5 0 1.7 1.4 3.3 1.4 5 0 1.7 1.4 3.3 1.4 5 0 1.7 1.4 3.3 1.4 5 0"/></svg>',
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5.5" r="2.2"/><path d="M12 8v5l-3.5 6M12 13l3.5 6M7 10.5 12 9l5 1.5"/></svg>',
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M9.5 2h5M12 2v3"/></svg>',
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19.5 12.6 12 20l-7.5-7.4a5 5 0 1 1 7.5-6.3 5 5 0 1 1 7.5 6.3Z"/><path d="M7 12c1.7 1.4 3.3 1.4 5 0s3.3-1.4 5 0"/></svg>',
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 4.5 6v5c0 4.5 3 8.5 7.5 10 4.5-1.5 7.5-5.5 7.5-10V6Z"/><path d="m9 11.5 2 2 4-4"/></svg>',
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8 21h8M12 17v4M7 4h10v4a5 5 0 0 1-10 0Z"/><path d="M7 5H4v2a3 3 0 0 0 3 3M17 5h3v2a3 3 0 0 1-3 3"/></svg>',
];
const CHECK = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';

/* Marcadores que ficam DENTRO de um <h1>, <h2> ou <p> no molde. Bloco dentro
   de parágrafo é HTML inválido: ao topar com o <p> de dentro o navegador FECHA
   o de fora, e o texto sai do estilo da seção — some o tamanho, a cor, o
   espaçamento. Como o editor do painel devolve o texto embrulhado em <p>, todo
   texto de seção caía nisso. Aqui o <p> vira quebra de linha e o resto da
   marcação (negrito, itálico, link) passa inteiro. */
const MARCADORES_DE_LINHA = new Set([
  "HERO_TITLE", "HERO_LEAD", "ABOUT_TITLE", "ABOUT_LEAD",
  "SEC_SERV_TITULO", "SEC_SERV_SUB", "SEC_ESTR_TITULO", "SEC_ESTR_SUB",
  "SEC_TAF_TITULO", "SEC_TAF_LEAD", "FOOTER_TAGLINE", "FOOTER_DIAS",
]);
const BLOCOS = "p|div|h[1-6]|li|ul|ol|blockquote|section|article|header|footer";
function linhaUnica(valor) {
  return String(valor == null ? "" : valor)
    /* Quebra dos DOIS lados: um bloco começa uma linha e termina outra. Só na
       tag de fechar, um bloco no meio do texto gruda no que vinha antes. As
       quebras repetidas somem na linha seguinte. */
    .replace(new RegExp(`</?(?:${BLOCOS})\\b[^>]*>`, "gi"), "<br>")
    .replace(/(?:\s*<br\s*\/?>\s*)+/gi, "<br>")
    .replace(/^(?:<br\s*\/?>)+|(?:<br\s*\/?>)+$/gi, "")
    .trim();
}

/* ==========================================================================
   SELO DE AVALIAÇÃO DO GOOGLE

   Fica acima dos depoimentos e leva à página de avaliações. O ganho não é
   enfeite: depoimento sem origem é frase que qualquer empresa escreve sobre
   si mesma. Com o selo, quem duvida clica e confere.

   NOTA E TOTAL SÓ APARECEM SE ESTIVEREM PREENCHIDOS. São afirmações sobre a
   reputação do negócio — se ninguém informou, o selo mostra a origem e o
   convite para ver, sem inventar número. Sem link, não há selo nenhum.
   ========================================================================== */
const G_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">' +
  '<path fill="#4285F4" d="M22.5 12.2c0-.7-.1-1.4-.2-2H12v3.9h5.9a5 5 0 0 1-2.2 3.3v2.7h3.6c2.1-2 3.2-4.9 3.2-7.9Z"/>' +
  '<path fill="#34A853" d="M12 23c2.9 0 5.4-1 7.2-2.6l-3.6-2.7c-1 .7-2.2 1-3.6 1-2.8 0-5.1-1.9-6-4.4H2.3v2.8A11 11 0 0 0 12 23Z"/>' +
  '<path fill="#FBBC05" d="M6 14.3a6.6 6.6 0 0 1 0-4.2V7.3H2.3a11 11 0 0 0 0 9.8L6 14.3Z"/>' +
  '<path fill="#EA4335" d="M12 5.4c1.6 0 3 .5 4.1 1.6l3.1-3.1A11 11 0 0 0 2.3 7.3L6 10.1c.9-2.6 3.2-4.7 6-4.7Z"/></svg>';

function seloGoogle(S) {
  const url = String(S.google_url || "").trim();
  if (!/^https?:\/\//.test(url)) return "";
  const nota = String(S.google_nota || "").trim();
  const total = String(S.google_total || "").replace(/\D/g, "");

  const numero = nota && total ? `<b>${esc(nota)}</b> · ${esc(total)} avaliações no Google`
    : nota ? `<b>${esc(nota)}</b> no Google`
    : "Ver as avaliações no Google";

  /* O aria-label repete o conteúdo em frase: quem usa leitor de tela ouviria
     "cinco estrelas cinco vírgula zero cento e onze" sem contexto nenhum. */
  const paraLeitor = nota && total ? `Nota ${nota} com ${total} avaliações no Google`
    : nota ? `Nota ${nota} no Google` : "Ver as avaliações no Google";

  return `<a class="selo-google" href="${esc(url)}" target="_blank" rel="noopener" aria-label="${esc(paraLeitor)}">
            ${G_SVG}
            <span class="selo-google__estrelas" aria-hidden="true">★★★★★</span>
            <span class="selo-google__num">${numero}</span>
          </a>`;
}

/* ==========================================================================
   O NÚMERO DO WHATSAPP, DECIDIDO NUM LUGAR SÓ

   O painel tem dois campos: o número CRU ("só números, com 55", que vira o
   wa.me) e o de EXIBIÇÃO ("(87) 90000-0000", que aparece escrito no site).
   Dois campos para o mesmo fato divergem — e divergiram em produção: o
   cliente atualizou o de exibição, o cru ficou com o valor de fábrica, e o
   botão flutuante (que sai do config.js, gerado do campo cru) abriu conversa
   com um número que não existe. Nenhum erro em tela nenhuma.

   Daqui em diante o publish INTEIRO usa esta função: o cru vale quando foi
   de fato preenchido; de fábrica ou vazio, o número é DERIVADO do campo de
   exibição — dígitos, com o 55 na frente quando faltar. Os dois campos
   continuam existindo; o que acaba é a possibilidade de o site usar um
   número que nenhum dos dois mostra.
   ========================================================================== */
const ZAP_DE_FABRICA = "5500000000000";
function numeroZap(S) {
  const cru = String(S.whatsapp || "").replace(/\D/g, "");
  if (cru && cru !== ZAP_DE_FABRICA) return cru;
  const visto = String(S.whatsapp_display || "").replace(/\D/g, "");
  if (visto.length >= 10) return visto.startsWith("55") && visto.length >= 12 ? visto : "55" + visto;
  return cru || ZAP_DE_FABRICA;
}

function setMarker(html, key, content) {
  const re = new RegExp(`(<!--#${key}-->)[\\s\\S]*?(<!--\\/${key}-->)`);
  if (!re.test(html)) throw new Error(`Marcador ${key} não encontrado`);
  const texto = MARCADORES_DE_LINHA.has(key) ? linhaUnica(content) : content;
  // replacement em função: evita que "$" no conteúdo seja interpretado ($$, $1…)
  return html.replace(re, (_m, open, close) => `${open}\n${texto}\n${close}`);
}
const fill = (tpl, map) => Object.entries(map).reduce((h, [k, v]) => h.split(`{{${k}}}`).join(v), tpl);
/* `nivel` do título do card: 3 na home (os cards vivem sob o H2 da seção) e
   2 no /blog/ (ali o pai é o H1 da página — h1→h3 pula um degrau, e leitor de
   tela navega por essa escada). O visual não muda: o estilo é da CLASSE
   `.post-card__title`, não da tag.

   As dimensões: o CSS já corta em 16/10 (`aspect-ratio` + `object-fit`), mas
   os atributos são o que deixa o navegador reservar o espaço ANTES do CSS e
   da imagem chegarem — é o CLS. Quando a capa é upload local, a medida real
   vem do arquivo; de fora, vale a caixa do card. */
/* ==========================================================================
   VÁRIAS MÍDIAS NUMA MATÉRIA DO FEED (1.34.0)

   A capa (`image`) continua sendo a PRIMEIRA mídia — é ela que vai no cartão
   da lista, no og:image e no Google. As demais fotos e vídeos ficam em
   `midias` (JSON), sem limite de quantidade. Com mais de uma, a página da
   matéria abre com um carrossel; com uma só, fica exatamente como antes.

   Só vale mídia NOSSA: foto enviada pelo painel (pasta de uploads) ou vídeo
   da pasta de vídeos, nome sem barra. Endereço de fora ou `javascript:` num
   src seria porta aberta para quem tiver a senha do painel — ou a roubar.
   ========================================================================== */
const MIDIA_URL = {
  foto: /^\/assets\/img\/uploads\/[A-Za-z0-9._-]+\.(jpe?g|png|webp|gif)$/i,
  video: /^\/assets\/video\/[A-Za-z0-9._-]+\.(mp4|webm|ogv)$/i,
};
const midiaValida = (m) => !!(m && MIDIA_URL[m.tipo] && MIDIA_URL[m.tipo].test(String(m.url || "")));
function midiasDe(p) {
  try {
    const lista = JSON.parse(p.midias || "[]");
    return Array.isArray(lista) ? lista.filter(midiaValida).map((m) => ({ tipo: m.tipo, url: m.url })) : [];
  } catch { return []; }
}
/* Todas as mídias da matéria, a capa primeiro. */
const todasAsMidias = (p) => [...(p.image ? [{ tipo: ehVideo(p.image) ? "video" : "foto", url: p.image }] : []), ...midiasDe(p)];
/* Confere o que o painel mandou em `midias`. Devolve a mensagem de erro, ou null. */
function prepararMidias(b) {
  if (!("midias" in b)) return null;
  let lista = b.midias;
  if (typeof lista === "string") { try { lista = lista.trim() ? JSON.parse(lista) : []; } catch { return "Mídias em formato inválido."; } }
  if (!Array.isArray(lista)) return "Mídias em formato inválido.";
  if (lista.length > 500) return "São no máximo 500 mídias por matéria.";
  if (!lista.every(midiaValida)) return "Uma das mídias não é válida. Envie o arquivo de novo.";
  b.midias = JSON.stringify(lista.map((m) => ({ tipo: m.tipo, url: m.url })));
  return null;
}
/* O CARROSSEL. Sem script ele já funciona: é uma faixa que rola para o lado e
   para em cada mídia (scroll-snap). O script só acrescenta setas, pontos,
   contador e teclado (assets/js/main.js, initCarrossel). Cada mídia aparece
   INTEIRA, na proporção dela, sobre fundo escuro — foto de celular em pé não
   perde cabeça nem pé para caber numa moldura deitada. Só a primeira foto
   carrega de cara; vídeo não baixa nada antes do play. */
const carrossel = (midias, titulo) => `<figure class="post__cover carrossel" data-carrossel aria-roledescription="carrossel" aria-label="${esc(`Fotos e vídeos: ${titulo}`)}">
          <div class="carrossel__trilho" tabindex="0">
            ${midias.map((m, i) => `<div class="carrossel__item" role="group" aria-roledescription="slide" aria-label="${i + 1} de ${midias.length}">
              ${m.tipo === "video"
                ? `<video src="${esc(m.url)}" controls preload="none" playsinline poster="${esc(capaDoVideo(m.url) || CAPA_VIDEO)}"></video>`
                : `<img src="${esc(urlOtimizada(m.url))}" alt="${esc(`${titulo} — foto ${i + 1} de ${midias.length}`)}"${i === 0 ? ' fetchpriority="high"' : ' loading="lazy"'} decoding="async"${medidasDoImg(m.url)}>`}
            </div>`).join("\n            ")}
          </div>
        </figure>`;
/* A capa do cartão: a foto, ou o quadro tirado do vídeo, ou — vídeo ainda sem
   quadro — a genérica. */
/* (1.38.1) Sem foto de capa, a capa é a 1ª mídia do carrossel — e, se for
   vídeo, o quadro tirado dele. Antes, publicação feita só com vídeos ou fotos
   no carrossel ia ao Feed com a miniatura QUEBRADA (src vazio). */
const primeiraMidia = (p) => todasAsMidias(p)[0] || null;
const capaDoCartao = (p) => { const m = primeiraMidia(p); if (!m) return "";
  return m.tipo === "video" ? (capaDoVideo(m.url) || CAPA_VIDEO) : urlOtimizada(m.url); };
/* (1.34.0) matéria com várias mídias ganha um selo com a contagem: o carrossel
   fica na página da matéria, e o selo avisa antes do clique. */
const seloMidias = (p) => { const n = todasAsMidias(p).length;
  return n > 1 ? `<span class="post-card__qtd" aria-label="${n} fotos e vídeos">${n}</span>` : ""; };
const postCard = (p, nivel = 3) => `<article class="post-card" data-reveal>
            ${capaDoCartao(p) ? `<a class="post-card__media${(primeiraMidia(p) || {}).tipo === "video" ? " post-card__media--video" : ""}" href="/blog/${esc(p.slug)}/" tabindex="-1" aria-hidden="true">${seloMidias(p)}<img src="${esc(capaDoCartao(p))}" alt="" loading="lazy"${medidasDoImg(capaDoCartao(p)) || ' width="900" height="563"'}></a>` : ""}
            <div class="post-card__body">
              <time class="post-card__date" datetime="${esc(p.date)}">${dateBR(p.date)}</time>
              <h${nivel} class="post-card__title"><a href="/blog/${esc(p.slug)}/">${esc(p.title)}</a></h${nivel}>
              <p class="post-card__excerpt">${esc(p.excerpt)}</p>
              <a class="post-card__more" href="/blog/${esc(p.slug)}/">Ler matéria →</a>
            </div>
          </article>`;

function publish() {
  const S = {}; for (const r of db.prepare("SELECT key,value FROM settings").all()) S[r.key] = r.value;
  const services = db.prepare("SELECT * FROM services ORDER BY sort,id").all();
  const works = db.prepare("SELECT * FROM portfolio ORDER BY sort,id").all();
  const deps = db.prepare("SELECT * FROM testimonials ORDER BY sort,id").all();
  /* A tabela team continua existindo no banco, mas não é mais lida: a área
     Equipe saiu do site e do painel. Apagá-la seria irreversível — o que o
     cliente já cadastrou fica guardado, e continua indo para o backup. */
  const posts = db.prepare("SELECT * FROM posts ORDER BY date DESC, id DESC").all();

  const stats = JSON.parse(S.stats || "[]").map((s) =>
    `<div class="stat"><dd class="stat__num">${esc(s.num)}</dd><dt class="stat__label">${esc(s.label)}</dt></div>`).join("\n            ");

  /* Cada modalidade é uma RAIA: número, ícone, nome e descrição em linha.
     O número sai do índice — é o que dá o ar de piscina e, de quebra, ajuda
     quem lê a saber quantas modalidades existem sem contar. */
  const servicesHtml = services.map((s, i) => `<article class="raia" data-reveal${i % 3 ? ` data-reveal-delay="${i % 3}"` : ""}>
            <div class="raia__n" aria-hidden="true">${String(i + 1).padStart(2, "0")}</div>
            <div class="raia__icone">${ICONS[i % ICONS.length]}</div>
            <div class="raia__corpo">
              <h3 class="raia__titulo">${esc(s.title)}</h3>
              <!-- ACEITA HTML: negrito, link e lista escritos no painel saem
                   formatados aqui. Passa pelo mesmo filtro de sempre, então
                   script continua sendo descartado. Antes era escapado, e as
                   tags apareciam como texto cru na tela. -->
              <div class="raia__texto">${blocoTexto(s.text)}</div>
            </div>
            <a class="raia__cta" href="/matricula/" aria-label="Garantir vaga em ${esc(s.title)}">Garantir vaga →</a>
          </article>`).join("\n          ");

  /* A PRIMEIRA foto ocupa o dobro no mosaico. Sem esse destaque, o bloco
     vira uma grade uniforme — que é justamente o formato de onde estamos
     saindo. `loading` fica "eager" só na primeira: ela aparece cedo na
     rolagem e adiar o carregamento dela deixaria um buraco visível. */
  /* As células do mosaico têm tamanho próprio no CSS (object-fit: cover); os
     atributos existem para a reserva de espaço, e 700×700 é a caixa pedida ao
     CDN. O alt continua vindo do TÍTULO da foto — é conteúdo, não decoração. */
  const worksHtml = works.map((w, i) => `<figure class="foto${i === 0 ? " foto--grande" : ""}" data-reveal${i % 3 ? ` data-reveal-delay="${i % 3}"` : ""}><img src="${esc(urlOtimizada(w.image))}" alt="${esc(w.title)} — Forms Fitness" loading="${i === 0 ? "eager" : "lazy"}"${medidasDoImg(w.image) || ' width="700" height="700"'}><figcaption class="foto__legenda">${esc(w.title)}<small>${esc(w.subtitle || "")}</small></figcaption></figure>`).join("\n          ");

  const bullets = JSON.parse(S.about_bullets || "[]").map((b) => `<li>${CHECK} ${esc(b)}</li>`).join("\n            ");

  /* Itens do TAF. Sem `CHECK` porque a lista do TAF já traz o próprio marcador
     pelo CSS (`.taf__list li::before`) — repetir o ícone daria dois.

     O `filter` derruba item vazio AQUI também, e não só no painel: o painel é
     uma tela, e tela pode ser contornada. Quem garante que a página nunca
     mostre um marcador solto é quem gera a página. */
  const tafItens = JSON.parse(S.taf_itens || "[]")
    .map((t) => String(t || "").trim())
    .filter(Boolean)
    .map((t) => `<li>${esc(t)}</li>`).join("\n            ");

  const depsHtml = deps.map((t, i) => `<figure class="card quote" data-reveal${i % 3 ? ` data-reveal-delay="${i % 3}"` : ""}>
            <div class="quote__stars" aria-label="5 de 5">★★★★★</div>
            <blockquote class="quote__text">“${linhaTexto(t.text)}”</blockquote>
            <figcaption class="quote__author"><span class="avatar">${esc(t.initials)}</span><span><span class="quote__name">${esc(t.name)}</span><br><span class="quote__role">${esc(t.role)}</span></span></figcaption>
          </figure>`).join("\n          ");

  const contactInfo = `<a class="contact-tile" href="https://wa.me/${esc(S.whatsapp)}" target="_blank" rel="noopener">
              <span class="contact-tile__icon"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M21 11.5a8.5 8.5 0 0 1-12.4 7.5L3 21l2-5.6A8.5 8.5 0 1 1 21 11.5Z"/></svg></span>
              <span><span class="contact-tile__label">WhatsApp — resposta rápida</span><br><span class="contact-tile__value">${esc(S.whatsapp_display)}</span></span>
            </a>
            <a class="contact-tile" href="mailto:${esc(S.contact_email)}">
              <span class="contact-tile__icon"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg></span>
              <span><span class="contact-tile__label">E-mail</span><br><span class="contact-tile__value">${esc(S.contact_email)}</span></span>
            </a>
            <a class="contact-tile" href="https://www.instagram.com/${esc(S.instagram)}/" target="_blank" rel="noopener">
              <span class="contact-tile__icon"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none"/></svg></span>
              <span><span class="contact-tile__label">Instagram</span><br><span class="contact-tile__value">@${esc(S.instagram)}</span></span>
            </a>`;

  /* Arrow explícita, NUNCA `.map(postCard)`: o map entrega o ÍNDICE como
     segundo argumento, que cai no parâmetro `nivel` e gera <h0>, <h1>, <h2> —
     o mesmo veneno do clássico ["1","2"].map(parseInt). Aconteceu aqui. */
  const blogHome = posts.slice(0, 3).map((p) => postCard(p)).join("\n          ");

  const jsonld = { "@context": "https://schema.org", "@graph": [
    { "@type": "Organization", "@id": `${SITE}/#org`, name: "Forms Fitness Academia Aquática",
      url: `${SITE}/`, logo: `${SITE}/assets/img/mark.svg`,
      email: S.contact_email, sameAs: [`https://www.instagram.com/${S.instagram}/`] },
    { "@type": "ExerciseGym", "@id": `${SITE}/#academia`, name: "Forms Fitness Academia Aquática",
      image: `${SITE}/assets/img/og-image.png`, url: `${SITE}/`,
      description: "Academia aquática em Caruaru-PE: natação infantil e adulta, hidroginástica e preparação TAF. 33 anos formando nadadores.",
      telephone: "+" + numeroZap(S),
      address: { "@type": "PostalAddress", addressLocality: "Caruaru", addressRegion: "PE", addressCountry: "BR" },
      areaServed: "Caruaru e região", priceRange: "$$",
      foundingDate: "1993",
      makesOffer: services.map((s) => ({ "@type": "Offer", itemOffered: { "@type": "Service", name: s.title } })),
      parentOrganization: { "@id": `${SITE}/#org` } },
    { "@type": "WebSite", url: `${SITE}/`, name: "Forms Fitness Academia Aquática", inLanguage: "pt-BR",
      publisher: { "@id": `${SITE}/#org` } },
  ] };
  const jsonldHtml = `<script type="application/ld+json">\n  ${JSON.stringify(jsonld, null, 2).replace(/\n/g, "\n  ")}\n  </script>`;

  const idx = path.join(ROOT, "index.html");
  let html = fs.readFileSync(idx, "utf8");
  html = setMarker(html, "JSONLD", "  " + jsonldHtml);
  html = setMarker(html, "HERO_BADGE", S.hero_badge);
  html = setMarker(html, "HERO_TITLE", S.hero_title);
  html = setMarker(html, "HERO_LEAD", S.hero_lead);
  html = setMarker(html, "STATS", "            " + stats);
  /* ============================ VÍDEO DA ESTRUTURA ======================
     O cliente cola o link como ele copia do navegador — do YouTube, do
     YouTube curto (youtu.be), do Shorts ou do Vimeo. Nenhum desses endereços
     funciona dentro de um <iframe>: é preciso o endereço de INCORPORAÇÃO.
     Converter aqui evita pedir a ele que saiba a diferença.

     Só o ID é aproveitado, e ele é filtrado a letras, números, hífen e
     sublinhado. Assim nada do que for colado no campo vira atributo solto
     dentro da tag — um link torto não consegue injetar HTML na página.

     Sem link, devolve vazio: a seção fica exatamente como está hoje, sem
     moldura nem buraco. */
  const embutirVideo = (url) => {
    const u = String(url || "").trim();
    if (!u) return "";
    /* Arquivo enviado pelo painel: toca no próprio site, sem terceiro nenhum.
       `preload="metadata"` baixa só o cabeçalho até alguém dar play — com
       "auto", o vídeo inteiro entraria no carregamento da home. */
    if (/^\/assets\/video\/[A-Za-z0-9._-]+$/.test(u)) {
      /* Com capa tirada do vídeo (1.33.0), ela vira o poster: sem ele o
         navegador mostra o primeiro quadro, que costuma ser preto. */
      const capa = capaDoVideo(u);
      return `<figure class="video-coluna" data-reveal>
            <video src="${esc(u)}" controls preload="metadata" playsinline${capa ? ` poster="${esc(capa)}"` : ""}
                   title="Vídeo da estrutura — Forms Fitness"></video>
          </figure>`;
    }
    const limpo = (x) => String(x || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40);
    let src = "";
    const yt = /(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/.exec(u);
    const vm = /vimeo\.com\/(?:video\/)?(\d{6,})/.exec(u);
    if (yt) src = `https://www.youtube-nocookie.com/embed/${limpo(yt[1])}`;   // -nocookie: não rastreia antes do aceite
    else if (vm) src = `https://player.vimeo.com/video/${limpo(vm[1])}`;
    if (!src) return "";
    return `<figure class="video-coluna video-coluna--externo" data-reveal>
            <iframe src="${esc(src)}" title="Vídeo da estrutura — Forms Fitness" loading="lazy"
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                    referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe>
          </figure>`;
  };
  const videoEstrutura = embutirVideo(S.estrutura_video);

  html = setMarker(html, "SEC_SERV_ROTULO", S.sec_serv_rotulo);
  html = setMarker(html, "SEC_SERV_TITULO", S.sec_serv_titulo);
  html = setMarker(html, "SEC_SERV_SUB", S.sec_serv_sub);
  html = setMarker(html, "SERVICES", "          " + servicesHtml);
  html = setMarker(html, "SEC_TAF_ROTULO", S.sec_taf_rotulo);
  html = setMarker(html, "SEC_TAF_TITULO", S.sec_taf_titulo);
  html = setMarker(html, "SEC_TAF_LEAD", S.sec_taf_lead);
  html = setMarker(html, "SEC_TAF_BOTAO", S.sec_taf_botao);
  html = setMarker(html, "SEC_ESTR_ROTULO", S.sec_estr_rotulo);
  html = setMarker(html, "SEC_ESTR_TITULO", S.sec_estr_titulo);
  html = setMarker(html, "SEC_ESTR_SUB", S.sec_estr_sub);
  html = setMarker(html, "ESTRUTURA_VIDEO", "        " + videoEstrutura);
  html = setMarker(html, "FOOTER_DIAS", S.footer_dias);
  html = setMarker(html, "ABOUT_TITLE", S.about_title);
  html = setMarker(html, "ABOUT_LEAD", S.about_lead);
  html = setMarker(html, "ABOUT_BULLETS", "            " + bullets);
  html = setMarker(html, "TAF_ITENS", "            " + tafItens);
  html = setMarker(html, "PORTFOLIO", "          " + worksHtml);
  html = setMarker(html, "TESTIMONIALS", "          " + depsHtml);
  html = setMarker(html, "SELO_GOOGLE", "          " + seloGoogle(S));
  html = setMarker(html, "BLOG", "          " + blogHome);
  html = setMarker(html, "SEC_CONTATO_ROTULO", S.sec_contato_rotulo);
  html = setMarker(html, "SEC_CONTATO_TITULO", S.sec_contato_titulo);
  html = setMarker(html, "SEC_CONTATO_SUB", S.sec_contato_sub);
  html = setMarker(html, "CONTACT_INFO", "            " + contactInfo);

  /* Cartão de endereço. O link do Maps sai do campo do painel; se estiver
     vazio, monta a busca pelo próprio endereço — assim o cartão nunca aparece
     sem destino, nem obriga o cliente a saber achar a URL do Maps. */
  const destinoMapa = S.maps_url && /^https?:\/\//.test(S.maps_url)
    ? S.maps_url
    : "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(S.endereco || "Caruaru PE");
  html = setMarker(html, "ENDERECO_CARD", `            <a class="mapa-card" href="${esc(destinoMapa)}" target="_blank" rel="noopener">
              <span class="mapa-card__pino" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>
              </span>
              <span class="mapa-card__texto">
                <span class="mapa-card__rotulo">Onde a gente fica</span>
                <span class="mapa-card__end">${esc(S.endereco || "Caruaru-PE")}</span>
                <span class="mapa-card__acao">Abrir no Google Maps ↗</span>
              </span>
            </a>`);

  html = setMarker(html, "FOOTER_TAGLINE", S.footer_tagline);
  html = setMarker(html, "CNPJ", S.cnpj);
  // atualiza QUALQUER wa.me/<numero> restante (footer etc.)
  html = html.replace(/wa\.me\/\d+/g, `wa.me/${numeroZap(S)}`);
  fs.writeFileSync(idx, html);

  /* ------------------------------- Blog ---------------------------------- */
  const blogTpl = fs.readFileSync(path.join(ROOT, "src", "blog.html"), "utf8");
  const postTpl = fs.readFileSync(path.join(ROOT, "src", "post.html"), "utf8");

  fs.writeFileSync(path.join(ROOT, "blog", "index.html"), fill(blogTpl, {
    POSTS_HTML: posts.map((p) => postCard(p, 2)).join("\n          ") || '<p class="blog-empty">Em breve, novidades por aqui! 🏊</p>',
  }));

  const keep = new Set(posts.map((p) => p.slug));
  for (const dir of fs.readdirSync(path.join(ROOT, "blog"), { withFileTypes: true }))
    if (dir.isDirectory() && !keep.has(dir.name))
      fs.rmSync(path.join(ROOT, "blog", dir.name), { recursive: true, force: true });

  for (const p of posts) {
    const paragraphs = blocoTexto(p.content);
    const pj = { "@context": "https://schema.org", "@type": "Article",
      headline: p.title, description: p.excerpt, image: absolutaNoSite(capaDoCartao(p)),
      datePublished: p.date, inLanguage: "pt-BR",
      author: { "@type": "Organization", name: "Forms Fitness Academia Aquática", url: `${SITE}/` },
      publisher: { "@id": `${SITE}/#org` },
      mainEntityOfPage: `${SITE}/blog/${p.slug}/` };
    /* A migalha de pão que a PÁGINA já mostra, agora dita ao Google no
       formato dele: é o que troca a URL crua por "Início › Feed › matéria"
       no resultado da busca. */
    const bc = { "@context": "https://schema.org", "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Início", item: `${SITE}/` },
        { "@type": "ListItem", position: 2, name: "Feed", item: `${SITE}/blog/` },
        { "@type": "ListItem", position: 3, name: p.title },
      ] };
    const dirP = path.join(ROOT, "blog", p.slug);
    fs.mkdirSync(dirP, { recursive: true });
    fs.writeFileSync(path.join(dirP, "index.html"), fill(postTpl, {
      TITLE: esc(p.title), EXCERPT: esc(p.excerpt), SLUG: esc(p.slug),
      /* O compartilhamento (og:image, JSON-LD) precisa de IMAGEM: rede social
         nenhuma aceita um .mp4 como capa de link. Matéria em vídeo entrega o
         quadro tirado do vídeo (1.33.0) — ou, sem ele, a capa genérica —, o
         mesmo do cartão. O JSON-LD recebia o próprio .mp4, em caminho
         relativo: o Google descartava a imagem do Article. */
      /* ABSOLUTA: o og:image e o JSON-LD vão para fora do site, e caminho
         relativo ali é descartado pelo validador e pelo WhatsApp. A capa do
         Unsplash já vem com http e passa direto; a enviada pelo painel (e a
         capa genérica de vídeo) começam com "/" e precisam do domínio. */
      IMAGE: esc(absolutaNoSite(capaDoCartao(p))),
      /* `preload="metadata"`: baixa só o cabeçalho, para saber duração e
         proporção. Com "auto", abrir a matéria puxaria o vídeo inteiro de quem
         só queria ler o texto. */
      /* (1.38.1) a mídia única pode estar no carrossel, e não na capa */
      COVER: todasAsMidias(p).length > 1 ? carrossel(todasAsMidias(p), p.title)
        : ((m) => !m ? ""
        : m.tipo === "video"
        ? `<figure class="post__cover post__cover--video"><video src="${esc(m.url)}" controls preload="metadata" playsinline poster="${esc(capaDoCartao(p))}"></video></figure>`
        : `<figure class="post__cover"><img src="${esc(urlOtimizada(m.url))}" alt="${esc(p.title)}" fetchpriority="high"${medidasDoImg(m.url) || ' width="1200" height="675"'}></figure>`)(primeiraMidia(p)),
      /* Sem medida real (capa remota), a reserva é 16/9 — é a proporção das
         capas do Unsplash usadas até aqui. Reserva aproximada segura mais o
         layout que reserva nenhuma. */
      IMAGE_DIMS: medidasDoImg(p.image) || ' width="1200" height="675"',
      DATE_ISO: esc(p.date), DATE_BR: dateBR(p.date),
      CONTENT_HTML: paragraphs,
      JSONLD: `<script type="application/ld+json">\n  ${JSON.stringify(pj, null, 2).replace(/\n/g, "\n  ")}\n  </script>\n  <script type="application/ld+json">\n  ${JSON.stringify(bc, null, 2).replace(/\n/g, "\n  ")}\n  </script>`,
    }));
  }

  /* ---------- índice de busca (search-index.json) ----------

     Um arquivo pequeno com título, endereço e resumo de cada página. A busca
     roda no NAVEGADOR sobre ele: o site tem algumas dezenas de páginas, o
     índice cabe em poucos KB, e assim não é preciso um endpoint de busca no
     servidor — que seria mais uma porta para sondar e um banco consultado a
     cada tecla digitada. */
  const semTags = (x) => String(x || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  const indiceBusca = [
    { t: "Início — Forms Fitness Academia Aquática", u: "/", tipo: "Página", d: semTags(S.hero_lead) },
    { t: "A Academia — 33 anos formando nadadores", u: "/#academia", tipo: "Página", d: semTags(S.about_lead) },
    { t: "Preparação para o TAF", u: "/#taf", tipo: "Modalidade", d: "Preparação para o Teste de Aptidão Física de concursos: PM, Bombeiros e Forças Armadas, com professores experientes em Caruaru-PE." },
    { t: "Estrutura da academia", u: "/#estrutura", tipo: "Página", d: "As fotos da piscina, dos vestiários e dos espaços da Forms Fitness." },
    { t: "Contato", u: "/#contato", tipo: "Página", d: `Fale com a Forms Fitness pelo WhatsApp ${S.whatsapp_display || ""} ou pelo e-mail ${S.contact_email || ""}.` },
    ...services.map((x) => ({ t: x.title, u: "/#modalidades", tipo: "Modalidade", d: semTags(x.text) })),
    ...posts.map((p) => ({ t: p.title, u: `/blog/${p.slug}/`, tipo: "Blog", d: semTags(p.excerpt) + " " + semTags(p.content).slice(0, 300) })),
    { t: "Matrícula online — Faça sua matrícula", u: "/matricula/", tipo: "Matrícula", d: "Faça a matrícula pela internet: escolha a turma, preencha os dados do aluno e do responsável e envie. A secretaria confirma pelo WhatsApp. Horário limite às 17h." },
    { t: "Política de Privacidade", u: "/privacidade/", tipo: "Institucional", d: "Como tratamos os seus dados pessoais: o que coletamos, por quê, com quem compartilhamos, prazos de guarda e como exercer os seus direitos pela LGPD." },
  ];
  fs.mkdirSync(path.join(ROOT, "assets", "data"), { recursive: true });
  fs.writeFileSync(path.join(ROOT, "assets", "data", "search-index.json"), JSON.stringify(indiceBusca));

  /* ---------- páginas fixas geradas de src/ ----------
     Ficam aqui, e não em arquivos soltos, para que o número do WhatsApp
     acompanhe o que o cliente salvou no painel — em vez de continuar o
     placeholder do dia em que a página foi escrita. */
  for (const pagina of ["busca", "privacidade", "matricula"]) {
    const tpl = path.join(ROOT, "src", `${pagina}.html`);
    if (!fs.existsSync(tpl)) continue;
    fs.mkdirSync(path.join(ROOT, pagina), { recursive: true });
    fs.writeFileSync(path.join(ROOT, pagina, "index.html"),
      fs.readFileSync(tpl, "utf8").replace(/wa\.me\/\d+(?![?\d])/g, `wa.me/${numeroZap(S)}`));
  }

  /* ------------------------------ Sitemap --------------------------------- */
  const today = new Date().toISOString().slice(0, 10);
  const urls = [
    `  <url><loc>${SITE}/</loc><lastmod>${today}</lastmod><changefreq>weekly</changefreq><priority>1.0</priority></url>`,
    `  <url><loc>${SITE}/blog/</loc><lastmod>${today}</lastmod><changefreq>weekly</changefreq><priority>0.8</priority></url>`,
    ...posts.map((p) => `  <url><loc>${SITE}/blog/${p.slug}/</loc><lastmod>${p.date || today}</lastmod><changefreq>monthly</changefreq><priority>0.7</priority></url>`),
    /* A /busca/ fica de FORA de propósito: é noindex, porque o conteúdo dela
       muda a cada termo e não é uma página de verdade. */
    `  <url><loc>${SITE}/privacidade/</loc><lastmod>${today}</lastmod><changefreq>yearly</changefreq><priority>0.3</priority></url>`,
    `  <url><loc>${SITE}/matricula/</loc><lastmod>${today}</lastmod><changefreq>monthly</changefreq><priority>0.9</priority></url>`,
  ];
  fs.writeFileSync(path.join(ROOT, "sitemap.xml"),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`);

  // config.js
  const cfgPath = path.join(ROOT, "assets/js/config.js");
  let cfg = fs.readFileSync(cfgPath, "utf8");
  cfg = cfg.replace(/WHATSAPP_NUMBER = "[^"]*"/, `WHATSAPP_NUMBER = "${numeroZap(S)}"`)
           .replace(/CONTACT_EMAIL = "[^"]*"/, `CONTACT_EMAIL = "${S.contact_email}"`);
  fs.writeFileSync(cfgPath, cfg);
  return { services: services.length, works: works.length, posts: posts.length };
}

/* ============================== BACKUP ==================================
   Todo o site vive num arquivo só. As cópias ficam FORA de `data/` para que
   um comando errado na pasta do banco não leve as cópias junto — o backup
   guardado ao lado do original protege contra defeito, não contra engano. */
const BACKUP_CFG = {
  destino: process.env.FF_BACKUPS ? path.resolve(process.env.FF_BACKUPS) : path.join(ROOT, "backups"),
  bancos: [path.join(DADOS, "site.db")],
  intervaloHoras: Number(process.env.BACKUP_HORAS) || 24,
  manter: Number(process.env.BACKUP_MANTER) || 30,
};

/* `node server.js --backup` força uma cópia agora, SEM subir o servidor. É o
   que o deploy.sh chama antes de encostar em qualquer coisa: se a atualização
   der errado, existe um ponto de retorno de segundos atrás. */
if (process.argv.includes("--backup")) {
  const { rodarBackup } = require("./backup");
  const feitos = rodarBackup(BACKUP_CFG, "manual");
  process.exit(feitos.length ? 0 : 1);
}
/* `node server.js --publicar` regenera as páginas a partir do banco, SEM subir
   o servidor.

   Ele existia só como botão do painel, e isso bastava enquanto o deploy era
   manual. Com a entrega automática deixou de bastar: o deploy precisa
   DESCARTAR as páginas geradas antes do `git pull` (senão o `--ff-only` recusa
   mexer em arquivo modificado) e refazê-las depois. Sem um gatilho de linha de
   comando, o descarte não teria volta — o site cairia para o texto do último
   commit e as edições feitas no painel sumiriam da tela, ainda que
   continuassem no banco.

   Sai com 1 se falhar, para o deploy conseguir avisar em vez de seguir achando
   que publicou. */
if (process.argv.includes("--publicar")) {
  try {
    publish();
    console.log("páginas republicadas a partir do banco");
    process.exit(0);
  } catch (e) {
    console.error("falhou ao publicar:", e.message);
    process.exit(1);
  }
}

/* `--backup-status` lista a situação em JSON — usado pelo verificar.sh. */
if (process.argv.includes("--backup-status")) {
  const { statusBackup } = require("./backup");
  console.log(JSON.stringify(statusBackup(BACKUP_CFG), null, 2));
  process.exit(0);
}

/* ==========================================================================
   MODO MANUTENÇÃO — duas camadas, porque uma sozinha não cobre tudo:

   1) Aqui no app: com a chave ligada, todo visitante recebe a página de aviso
      com HTTP 503. Quem está logado no painel continua vendo o site normal,
      para poder conferir antes de reabrir.

   2) No nginx: o MESMO arquivo é servido quando o app está FORA DO AR
      (502/503/504). É o que cobre restart, deploy e queda — momentos em que
      não existe app para responder coisa nenhuma, e sem o qual o visitante
      veria a tela cinza de "502 Bad Gateway".

   Por isso a página é gravada em DISCO como arquivo estático: o nginx precisa
   conseguir lê-la sem depender do Node. E por isso ela não referencia nenhum
   arquivo externo — CSS e desenho vão embutidos, senão apareceriam quebrados
   justamente na hora em que o servidor não responde.
   ========================================================================== */
const emManutencao = () => getS("manutencao") === "1";

function gerarPaginaManutencao(S) {
  const titulo = S.manutencao_titulo || "Estamos atualizando o site";
  const texto = S.manutencao_texto || "Volte em instantes.";
  const zap = numeroZap(S);
  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="robots" content="noindex, nofollow">
  <title>${esc(titulo)} — Forms Fitness</title>
  <style>
    /* CSS embutido de propósito: se o app estiver fora do ar, o styles.css
       também não é servido — esta página tem de se sustentar sozinha. As
       fontes são as do sistema pelo mesmo motivo. */
    *{box-sizing:border-box;margin:0}
    body{min-height:100vh;display:grid;place-items:center;padding:2rem;
      background:radial-gradient(700px 420px at 80% 0%,rgba(31,168,220,.16),transparent 60%),
                 radial-gradient(560px 380px at 0% 100%,rgba(126,211,33,.12),transparent 60%),#F4FAFE;
      font-family:"Nunito Sans",system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#0E2A4A;line-height:1.65}
    .caixa{max-width:34rem;text-align:center;background:#fff;border-radius:20px;padding:3rem 2.4rem;
      box-shadow:0 18px 46px -16px rgba(8,59,126,.28)}
    h1{font-family:Archivo,system-ui,sans-serif;font-weight:900;font-size:clamp(1.5rem,4vw,2.1rem);
      line-height:1.15;margin-bottom:.8rem;color:#0B4EA2}
    p{color:#48617E}
    .onda{margin:0 auto 1.6rem;display:block}
    .zap{display:inline-flex;align-items:center;gap:.5rem;margin-top:1.6rem;padding:.85rem 1.7rem;
      border-radius:999px;background:linear-gradient(120deg,#8FE334,#7ED321);color:#072B5C;
      text-decoration:none;font-weight:800;font-family:Archivo,system-ui,sans-serif}
    .marca{margin-top:2rem;padding-top:1.4rem;border-top:1px solid rgba(11,78,162,.14);
      font-family:Archivo,system-ui,sans-serif;letter-spacing:.06em;color:#0B4EA2;font-weight:800;font-size:.9rem}
    .pulso{animation:pulso 2.6s ease-in-out infinite}
    @keyframes pulso{0%,100%{opacity:1;transform:translateY(0)}50%{opacity:.7;transform:translateY(-6px)}}
    @media(prefers-reduced-motion:reduce){.pulso{animation:none}}
  </style>
</head>
<body>
  <main class="caixa">
    <svg class="onda pulso" width="96" height="96" viewBox="0 0 24 24" fill="none"
         stroke="#1FA8DC" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"
         role="img" aria-label="Forms Fitness">
      <circle cx="16.5" cy="6.5" r="2.2" fill="#7ED321" stroke="none"/>
      <path d="m4 13 4.5-3.5L14 12l4-2.5" stroke="#0B4EA2"/>
      <path d="M2 18c1.7 1.4 3.3 1.4 5 0 1.7 1.4 3.3 1.4 5 0 1.7 1.4 3.3 1.4 5 0 1.7 1.4 3.3 1.4 5 0"/>
      <path d="M2 21.5c1.7 1.4 3.3 1.4 5 0 1.7 1.4 3.3 1.4 5 0 1.7 1.4 3.3 1.4 5 0 1.7 1.4 3.3 1.4 5 0" opacity=".45"/>
    </svg>
    <h1>${esc(titulo)}</h1>
    <p>${esc(texto)}</p>
    ${zap ? `<a class="zap" href="https://wa.me/${esc(zap)}" target="_blank" rel="noopener">Falar no WhatsApp</a>` : ""}
    <p class="marca">FORMS FITNESS · ACADEMIA AQUÁTICA</p>
  </main>
</body>
</html>`;
  fs.writeFileSync(path.join(ROOT, "manutencao.html"), html);
  return html;
}

/* ------------------------------ HTTP util --------------------------------- */

const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".json": "application/json",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
  ".webmanifest": "application/manifest+json", ".xml": "application/xml", ".txt": "text/plain",
  /* Sem estes, o navegador recebe o vídeo como "application/octet-stream" e
     baixa o arquivo em vez de tocar. */
  ".mp4": "video/mp4", ".webm": "video/webm", ".ogv": "video/ogg" };
const json = (res, code, obj) => { res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" }); res.end(JSON.stringify(obj)); };
const readBody = (req) => new Promise((ok, bad) => {
  let d = "", n = 0;
  req.on("data", (c) => { n += c.length; if (n > 25e6) { bad(new Error("payload muito grande")); req.destroy(); } d += c; });
  req.on("end", () => { try { ok(d ? JSON.parse(d) : {}); } catch { bad(new Error("JSON inválido")); } });
});
const TABLES = { services: ["title", "text", "sort"], portfolio: ["title", "subtitle", "image", "sort"],
  testimonials: ["text", "name", "role", "initials", "sort"], team: ["name", "role", "bio", "photo", "sort"],
  posts: ["title", "slug", "excerpt", "content", "image", "midias", "date", "sort"] };
const KEYS = ["hero_badge", "hero_title", "hero_lead", "stats", "about_title", "about_lead", "about_bullets",
  "whatsapp", "whatsapp_display", "contact_email", "instagram", "footer_tagline", "cnpj",
  "endereco", "maps_url",
  "sec_serv_rotulo", "sec_serv_titulo", "sec_serv_sub",
  "sec_estr_rotulo", "sec_estr_titulo", "sec_estr_sub",
  "estrutura_video", "footer_dias",
  "sec_taf_rotulo", "sec_taf_titulo", "sec_taf_lead", "sec_taf_botao", "taf_itens",
  "sec_contato_rotulo", "sec_contato_titulo", "sec_contato_sub",
  /* Selo do Google. Esta lista é de PERMISSÃO: chave que não está aqui é
     descartada em silêncio pelo PUT — o campo aparece no painel, a pessoa
     salva, o aviso diz "salvo" e nada muda. Acrescentar campo no painel sem
     acrescentar aqui é o jeito mais fácil de criar um botão que mente. */
  "google_url", "google_nota", "google_total"];

/* A página impressa (ficha, contrato, relatório) precisa de script inline — o
   ajuste que faz o documento caber numa folha — e de imagem do próprio site.
   Nada de fora: nem fonte, nem script, nem conexão. */
const CSP_IMPRESSAO = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; " +
  "img-src 'self' data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'";

/* O que o site serve em disco: as páginas geradas, os assets e o painel. */
const PASTAS_PUBLICAS = new Set(["assets", "blog", "busca", "matricula", "privacidade", "admin", ".well-known"]);
const ARQUIVOS_PUBLICOS = new Set(["/index.html", "/robots.txt", "/sitemap.xml", "/manifest.webmanifest", "/manutencao.html"]);

/* ==========================================================================
   A GESTÃO DA ACADEMIA (1.20.0)

   Vive em gestao/: esquema, contas, documentos e rotas. Instala as tabelas no
   mesmo banco — um arquivo para o backup, uma cópia para o deploy proteger.

   AQUI, e não no começo do arquivo (1.24.1): instalar é ESCREVER no banco, e
   os comandos de linha lá em cima (--publicar, --backup, --backup-status) não
   devem escrever. A entrega automática os roda como o usuário `deploy`, que
   não pode gravar no banco do serviço — com a instalação no começo, o
   `--publicar` morria na primeira atualização para a 1.20 e as páginas não
   eram refeitas. Quem instala é o SERVIÇO, ao subir.
   ========================================================================== */
require("./gestao/esquema").instalar({ db, getS, setS, hashSenha });
prepararSessoes();

/* ==========================================================================
   A ACADEMIA NÃO TEM AULA EXPERIMENTAL (1.40.2, pedido de 11/12/2026)

   O texto de fábrica prometia "aula experimental" no subtítulo do Contato e
   no fim de duas matérias do blog. Trocar o padrão no código não basta: no
   banco de produção esses textos JÁ ESTÃO GRAVADOS (o seed os escreveu na
   instalação), e é do banco que a página é montada.

   Troca só as frases de fábrica, palavra por palavra — texto que o cliente
   escreveu não é reescrito por adivinhação. Se sobrar "aula experimental" em
   algum outro lugar do banco, o registro diz onde, para alguém tirar à mão.

   Roda AQUI (serviço subindo), e não no topo: o `--publicar` da entrega roda
   como outro usuário, sem escrita no banco. E como esse `--publicar` acontece
   ANTES de o serviço subir com esta versão, as páginas saíram com o texto
   velho — por isso, se algo mudou, o serviço republica.
   ========================================================================== */
const TROCAS_SEM_EXPERIMENTAL = [
  ["Agende sua aula experimental — a primeira braçada é por nossa conta.",
   "Tire suas dúvidas sobre turmas, horários e matrícula — a gente responde pelo WhatsApp."],
  ["Venha fazer uma aula experimental!", "Venha conhecer a academia!"],
  ["Agende sua aula experimental gratuita!", "Venha conhecer a academia!"],
];
function tirarAulaExperimental() {
  const trocar = (texto) => TROCAS_SEM_EXPERIMENTAL.reduce((t, [de, para]) => t.split(de).join(para), String(texto));
  let mudou = 0;
  for (const { key, value } of db.prepare("SELECT key, value FROM settings").all()) {
    const novo = trocar(value);
    if (novo !== value) { setS(key, novo); mudou++; }
  }
  for (const p of db.prepare("SELECT id, title, excerpt, content FROM posts").all()) {
    const excerpt = trocar(p.excerpt || ""), content = trocar(p.content || "");
    if (excerpt !== (p.excerpt || "") || content !== (p.content || "")) {
      db.prepare("UPDATE posts SET excerpt=?, content=? WHERE id=?").run(excerpt, content, p.id);
      mudou++;
    }
  }
  const sobrou = [
    ...db.prepare("SELECT key FROM settings WHERE value LIKE '%aula experimental%'").all().map((r) => "configuração " + r.key),
    ...db.prepare("SELECT title FROM posts WHERE excerpt LIKE '%aula experimental%' OR content LIKE '%aula experimental%'").all()
      .map((r) => "matéria “" + r.title + "”"),
  ];
  if (sobrou.length) console.warn("  ! ainda fala em aula experimental (tirar no painel): " + sobrou.join("; "));
  return mudou;
}
try {
  const trocados = tirarAulaExperimental();
  if (trocados) {
    publish();
    console.log(`  · aula experimental tirada de ${trocados} texto(s) do banco; páginas republicadas`);
  }
} catch (e) {
  /* Falhar aqui não pode derrubar o site: o pior caso é o texto velho
     continuar na tela, que é como ele já estava. */
  console.error("  ! não consegui tirar a aula experimental do banco:", e.message);
}

const gestao = require("./gestao/rotas").criar({
  db, getS, setS, hashSenha, confereSenha, htmlLimpo, readBody, json, ipDoCliente,
  CSP_IMPRESSAO, derrubarSessoes,
  aindaAutenticado: (req) => authed(req, { renovar: false }),
  versao: APP_VERSION, driver: DRIVER_NOME, iniciadoEm: new Date().toISOString(), site: SITE,
});
const auditoria = gestao.auditoria;

/* ------------------------------ Servidor ---------------------------------- */
http.createServer(async (req, res) => {
  const p = new URL(req.url, `http://localhost:${PORT}`).pathname;

  /* ==========================================================================
     CABEÇALHOS DE PROTEÇÃO — em TODA resposta, antes de qualquer rota

     · nosniff       — impede o navegador de "adivinhar" que um .txt é script
     · frame-options — impede o site dentro de um iframe alheio (clickjacking)
     · referrer      — o endereço da nossa página não vaza para terceiros
     · permissions   — nega câmera, microfone e localização a qualquer script
     · HSTS          — só sob HTTPS: manda o navegador nunca mais tentar http,
                       o que fecha a janela do ataque de downgrade. Emitido pelo
                       app e não pelo nginx para valer em todas as áreas.
     ========================================================================== */
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), interest-cohort=()");
  if (req.headers["x-forwarded-proto"] === "https")
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");

  try {
    /* Modo manutenção: barra o visitante, mas deixa passar o painel, a API e
       os assets. Quem tem sessão de administrador continua vendo o site
       normal — é assim que se confere o resultado antes de reabrir. */
    if (emManutencao() && !p.startsWith("/admin") && !p.startsWith("/api/")
        && !p.startsWith("/assets/") && !p.startsWith("/.well-known/") && !authed(req)) {
      const arq = path.join(ROOT, "manutencao.html");
      const corpo = fs.existsSync(arq) ? fs.readFileSync(arq) : "Estamos atualizando o site. Volte em instantes.";
      /* 503 + Retry-After diz ao Google que é TEMPORÁRIO. Com 200 ele
         indexaria a página de aviso no lugar do site; com 404 concluiria que
         as páginas sumiram e as tiraria do índice. */
      res.writeHead(503, { "Content-Type": MIME[".html"], "Retry-After": "3600", "Cache-Control": "no-store" });
      return res.end(corpo);
    }

    if (p.startsWith("/api/")) {
      /* O formulário de matrícula do site e a lista de turmas que ele oferece
         são as ÚNICAS rotas de /api/ abertas ao público. Ficam antes do login
         de propósito — e só elas. */
      if (p.startsWith("/api/publico/") && await gestao.publico(req, res, p)) return;

      if (p === "/api/login" && req.method === "POST") {
        const ip = ipDoCliente(req);
        const { password, usuario } = await readBody(req);
        /* Sem usuário digitado, é o "admin" — o login de sempre (e o da suíte
           antiga) continua funcionando sem mudar nada. */
        const login = String(usuario || "admin").trim().toLowerCase().slice(0, 40) || "admin";
        /* O balde por CONTA soma os erros de todos os endereços contra aquele
           usuário — é como o ataque distribuído deixa de ser invisível. */
        const v = limite.verificar("painel", ip, login);
        if (!v.ok) { res.setHeader("Retry-After", String(v.esperar)); return json(res, 429, { error: v.mensagem }); }
        const conta = db.prepare("SELECT * FROM usuarios WHERE login=? AND ativo=1").get(login);
        /* Usuário inexistente gasta o MESMO tempo que senha errada: senão o
           relógio contaria quais logins existem. E a mensagem é a mesma. */
        const certa = conta ? confereSenha(password, conta.senha) : (confereSenha(password, HASH_ISCA), false);
        if (!certa) {
          limite.errou("painel", ip, login);
          /* Só a tentativa que CHEGOU a conferir a senha: as que o limitador
             barrou antes (429) não entram — senão um robô insistente encheria
             a auditoria mais depressa do que o freio o segura. */
          auditoria.registrar({ usuario: { login }, acao: "Tentativa de entrar recusada", alvo: `usuário "${login}"`,
            metodo: "POST", rota: p, status: 401, ip });
          return json(res, 401, { error: "Usuário ou senha incorretos" });
        }
        limite.acertou("painel", ip, login);
        auditoria.registrar({ usuario: conta, acao: "Entrou no sistema", metodo: "POST", rota: p, status: 200, ip });
        // acertou com o formato antigo: regrava em scrypt e o velho some
        if (!conta.senha.startsWith("scrypt$"))
          db.prepare("UPDATE usuarios SET senha=? WHERE id=?").run(hashSenha(password), conta.id);
        const t = crypto.randomBytes(24).toString("hex");
        criarSessao(t, conta.id);
        /* Max-Age: sessão sem prazo é sessão eterna — um cookie roubado valeria
           para sempre. Secure sob HTTPS impede que ele trafegue em claro. */
        res.setHeader("Set-Cookie", cookieSessao(t, req));
        return json(res, 200, { ok: true });
      }
      const usuario = authed(req);
      if (!usuario) return json(res, 401, { error: "Não autenticado", sessao: "encerrada" });
      /* O prazo do cookie anda junto com o da sessão (ver cookieSessao). O aviso
         em tempo real fica de fora: ele não renova a sessão, então não pode
         esticar o cookie. */
      if (p !== "/api/gestao/eventos") res.setHeader("Set-Cookie", cookieSessao(tokenDe(req), req));
      /* Toda requisição que MUDA algo entra na auditoria, com o status que
         teve — o gancho fica aqui, antes de qualquer rota, para que rota nova
         não precise lembrar de se registrar. */
      if (req.method !== "GET" && req.method !== "HEAD") auditoria.acompanhar(req, res, p, usuario, ipDoCliente(req));
      if (p === "/api/me") return json(res, 200, { ok: true, version: APP_VERSION,
        usuario: { id: usuario.id, nome: usuario.nome, login: usuario.login, admin: !!usuario.admin } });

      if (p.startsWith("/api/gestao/") && await gestao.api(req, res, p, usuario)) return;

      /* Liga/desliga o modo manutenção e devolve o estado atual. O GET serve
         para a tela do painel abrir já preenchida. */
      if (p === "/api/stats") return json(res, 200, statsAcessos());
      if (p === "/api/manutencao") {
        if (req.method === "POST") {
          const { ligar, titulo, texto } = await readBody(req);
          if (titulo !== undefined) setS("manutencao_titulo", titulo);
          if (texto !== undefined) setS("manutencao_texto", texto);
          setS("manutencao", ligar ? "1" : "0");
          const S = {}; for (const r of db.prepare("SELECT key,value FROM settings").all()) S[r.key] = r.value;
          gerarPaginaManutencao(S);   // regrava o arquivo que o nginx usa nas quedas
          console.log("  · modo manutenção " + (ligar ? "LIGADO" : "desligado"));
        }
        return json(res, 200, { ok: true, ligado: emManutencao(),
          titulo: getS("manutencao_titulo") || "", texto: getS("manutencao_texto") || "" });
      }
      if (p === "/api/logout" && req.method === "POST") {
        const tk = tokenDe(req); if (tk) apagarSessao(tk);
        res.setHeader("Set-Cookie", "sid=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0");
        return json(res, 200, { ok: true });
      }
      if (p === "/api/password" && req.method === "POST") {
        /* Aqui também se adivinha senha: este endereço recebe a senha ATUAL.
           Sem freio, quem roubasse um cookie de sessão poderia testar a senha
           atual à vontade por aqui, contornando o login. */
        const ipT = ipDoCliente(req);
        const vT = limite.verificar("troca-senha", ipT, usuario.login);
        if (!vT.ok) { res.setHeader("Retry-After", String(vT.esperar)); return json(res, 429, { error: vT.mensagem }); }
        const { current, next } = await readBody(req);
        /* Cada um troca a PRÓPRIA senha. A de outra pessoa, só o
           administrador, pela tela de Usuários. */
        const guardada = db.prepare("SELECT senha FROM usuarios WHERE id=?").get(usuario.id).senha;
        if (!confereSenha(current, guardada)) {
          limite.errou("troca-senha", ipT, usuario.login);
          return json(res, 400, { error: "Senha atual incorreta" });
        }
        limite.acertou("troca-senha", ipT, usuario.login);
        if (!next || String(next).length < 8) return json(res, 400, { error: "A nova senha precisa de ao menos 8 caracteres." });
        if (confereSenha(next, guardada)) return json(res, 400, { error: "A nova senha é igual à atual." });
        db.prepare("UPDATE usuarios SET senha=? WHERE id=?").run(hashSenha(next), usuario.id);
        /* Trocar a senha derruba as OUTRAS sessões desta pessoa: se alguém
           tinha um cookie roubado, é agora que ele para de valer. */
        derrubarSessoes(usuario.id, tokenDe(req));
        return json(res, 200, { ok: true });
      }
      if (p === "/api/content") {
        const S = {}; for (const k of KEYS) S[k] = getS(k) || "";
        return json(res, 200, {
          settings: S,
          services: db.prepare("SELECT * FROM services ORDER BY sort,id").all(),
          portfolio: db.prepare("SELECT * FROM portfolio ORDER BY sort,id").all(),
          testimonials: db.prepare("SELECT * FROM testimonials ORDER BY sort,id").all(),
          team: db.prepare("SELECT * FROM team ORDER BY sort,id").all(),
          posts: db.prepare("SELECT * FROM posts ORDER BY date DESC, id DESC").all(),
        });
      }
      if (p === "/api/settings" && req.method === "PUT") {
        const b = await readBody(req);
        for (const [k, v] of Object.entries(b)) if (KEYS.includes(k)) setS(k, v);
        return json(res, 200, { ok: true });
      }
      const tm = p.match(/^\/api\/(services|portfolio|testimonials|team|posts)(?:\/(\d+))?$/);
      if (tm) {
        const table = tm[1], id = tm[2], cols = TABLES[table];
        const b = (req.method === "POST" || req.method === "PUT") ? await readBody(req) : {};
        if (table === "posts" && (req.method === "POST" || req.method === "PUT")) {
          const erro = prepararMidias(b);   // (1.34.0)
          if (erro) return json(res, 400, { error: erro });
          if (b.slug || b.title) {
            b.slug = slug(b.slug || b.title || "post") || "post";
            const clash = db.prepare("SELECT id FROM posts WHERE slug=?").get(b.slug);
            if (clash && String(clash.id) !== String(id || "")) b.slug = `${b.slug}-${Date.now().toString(36)}`;
          }
        }
        if (req.method === "POST" && !id) {
          limparRicos(table, b);
          const use = cols.filter((c) => c in b);
          db.prepare(`INSERT INTO ${table}(${use.join(",")}) VALUES(${use.map(() => "?").join(",")})`).run(...use.map((c) => b[c]));
          return json(res, 200, { ok: true });
        }
        if (req.method === "PUT" && id) {
          limparRicos(table, b);
          const use = cols.filter((c) => c in b);
          if (use.length) db.prepare(`UPDATE ${table} SET ${use.map((c) => c + "=?").join(",")} WHERE id=?`).run(...use.map((c) => b[c]), id);
          return json(res, 200, { ok: true });
        }
        if (req.method === "DELETE" && id) {
          db.prepare(`DELETE FROM ${table} WHERE id=?`).run(id);
          return json(res, 200, { ok: true });
        }
      }
      /* ========================= ENVIO DE VÍDEO =========================
         Recebe o arquivo em BINÁRIO e grava enquanto chega. O nome original
         vem por cabeçalho, porque o corpo inteiro é o vídeo.

         O tipo é decidido pelo Content-Type E confirmado pela extensão que
         gravamos — nunca pelo nome que o navegador mandou. Assim ninguém
         renomeia um .html para .mp4 e consegue servi-lo do nosso domínio. */
      if (p === "/api/upload-video" && req.method === "POST") {
        const tipos = { "video/mp4": ".mp4", "video/webm": ".webm", "video/ogg": ".ogv", "video/quicktime": ".mp4" };
        const ext = tipos[String(req.headers["content-type"] || "").split(";")[0].trim()];
        if (!ext) return json(res, 400, { error: "Formato não aceito. Envie MP4 ou WEBM." });

        const declarado = Number(req.headers["content-length"] || 0);
        if (declarado > VIDEO_MAX)
          return json(res, 413, { error: `O vídeo tem ${Math.round(declarado / 1048576)} MB. O limite é ${Math.round(VIDEO_MAX / 1048576)} MB — para vídeos maiores, suba no YouTube e cole o link.` });

        const bruto = decodeURIComponent(String(req.headers["x-nome-arquivo"] || "video"));
        const base = slug(path.parse(bruto).name).slice(0, 40) || "video";
        const arquivo = `${Date.now().toString(36)}-${base}${ext}`;
        const destino = path.join(VIDEO_DIR, arquivo);

        await new Promise((pronto, falhou) => {
          const saida = fs.createWriteStream(destino);
          let bytes = 0, abortou = false;
          req.on("data", (c) => {
            bytes += c.length;
            /* O content-length pode mentir: quem controla o cabeçalho controla
               o número. Contar de verdade é o que impede encher o disco. */
            if (bytes > VIDEO_MAX && !abortou) {
              abortou = true;
              saida.destroy(); req.destroy();
              try { fs.unlinkSync(destino); } catch {}
              falhou(new Error("vídeo acima do limite"));
            }
          });
          req.on("error", falhou);
          saida.on("error", falhou);
          saida.on("finish", () => { if (!abortou) pronto(); });
          req.pipe(saida);
        }).catch((e) => { throw e; });

        const kb = Math.round(fs.statSync(destino).size / 1024);
        console.log(`  · vídeo recebido: ${arquivo} (${kb} KB)`);
        return json(res, 200, { ok: true, path: `/assets/video/${arquivo}`, bytes: kb * 1024 });
      }

      /* ------------------------------------------ capa do vídeo (1.33.0)
         O painel tira a foto do vídeo no navegador e manda para cá. O NOME
         do arquivo não vem do navegador: ele sai do vídeo, que tem de existir
         na pasta dos vídeos — assim ninguém escreve fora dela nem grava a
         capa de um vídeo que não é daqui. E o conteúdo é conferido pelos
         BYTES: um JPEG começa com FF D8 FF, diga o navegador o que disser. */
      if (p === "/api/capa-video" && req.method === "POST") {
        const { video, dataUrl } = await readBody(req);
        const mv = /^\/assets\/video\/([A-Za-z0-9._-]+)\.(mp4|webm|ogv)$/i.exec(String(video || ""));
        if (!mv || !fs.existsSync(path.join(VIDEO_DIR, mv[1] + "." + mv[2])))
          return json(res, 400, { error: "Vídeo não encontrado." });
        const md = /^data:image\/jpeg;base64,([A-Za-z0-9+\/=]+)$/.exec(String(dataUrl || ""));
        if (!md) return json(res, 400, { error: "A capa precisa ser uma imagem JPEG." });
        const bytes = Buffer.from(md[1], "base64");
        if (bytes.length > 3 * 1024 * 1024) return json(res, 413, { error: "Capa grande demais (máx. 3 MB)." });
        if (!(bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff))
          return json(res, 400, { error: "O arquivo não é um JPEG." });
        /* Grava num temporário e RENOMEIA: quem abrir a página no meio da
           gravação vê a capa antiga ou a nova, nunca meia imagem. */
        const destino = path.join(VIDEO_DIR, mv[1] + ".jpg");
        const temp = destino + ".tmp-" + process.pid;
        fs.writeFileSync(temp, bytes);
        fs.renameSync(temp, destino);
        console.log(`  · capa do vídeo gravada: ${mv[1]}.jpg (${Math.round(bytes.length / 1024)} KB)`);
        return json(res, 200, { ok: true, capa: "/assets/video/" + mv[1] + ".jpg" });
      }

      /* Os vídeos que ainda não têm capa: os das matérias do Feed e o da
         Estrutura. É o que o painel usa para dar capa aos vídeos que já
         estavam no ar antes desta versão. */
      if (p === "/api/videos-sem-capa" && req.method === "GET") {
        const semCapa = (u) => ehVideo(u) && /^\/assets\/video\/[A-Za-z0-9._-]+$/.test(u)
          && fs.existsSync(path.join(VIDEO_DIR, path.basename(u))) && !capaDoVideo(u);
        const faltam = [];
        for (const r of db.prepare("SELECT id, title, image FROM posts WHERE image<>''").all())
          if (semCapa(r.image)) faltam.push({ tabela: "posts", id: r.id, titulo: r.title, video: r.image });
        const est = getS("estrutura_video") || "";
        /* (1.34.0) os vídeos do carrossel */
        for (const r of db.prepare("SELECT id, title, midias FROM posts WHERE midias IS NOT NULL AND midias<>''").all())
          for (const m of midiasDe(r))
            if (m.tipo === "video" && semCapa(m.url) && !faltam.some((f) => f.video === m.url))
              faltam.push({ tabela: "posts", id: r.id, titulo: r.title, video: m.url });
        if (semCapa(est) && !faltam.some((f) => f.video === est))
          faltam.push({ tabela: "settings", id: "estrutura_video", titulo: "Vídeo da Estrutura", video: est });
        res.setHeader("Cache-Control", "no-store");
        return json(res, 200, { videos: faltam });
      }

      if (p === "/api/upload" && req.method === "POST") {
        const { name, dataUrl } = await readBody(req);
        /* SVG fica DE FORA de propósito: é XML e pode carregar <script> dentro.
           Servido como image/svg+xml a partir do nosso domínio, ele executaria
           na origem do site — XSS armazenado por upload. Foi uma das falhas
           reais encontradas na auditoria do BemEstar. As fotos do painel são
           todas raster; os SVGs do layout são arquivos do projeto. */
        const m = /^data:(image\/(?:png|jpe?g|webp|gif));base64,(.+)$/.exec(dataUrl || "");
        if (!m) return json(res, 400, { error: "Envie uma imagem PNG, JPG, WEBP ou GIF." });
        const safe = slug(path.parse(name || "foto").name).slice(0, 40) || "foto";
        const ext = "." + m[1].split("/")[1].replace("jpeg", "jpg");
        const file = `${Date.now().toString(36)}-${safe}${ext}`;
        fs.writeFileSync(path.join(UPLOAD_DIR, file), Buffer.from(m[2], "base64"));
        return json(res, 200, { ok: true, path: `/assets/img/uploads/${file}` });
      }
      if (p === "/api/publish" && req.method === "POST") return json(res, 200, { ok: true, ...publish() });
      return json(res, 404, { error: "Rota não encontrada" });
    }

    /* Ficha, contrato, relatórios e as imagens privadas (foto do aluno,
       assinaturas): páginas de verdade, abertas em outra aba para imprimir,
       mas só com sessão. Sem login, voltam para a tela de entrada. */
    if (p.startsWith("/admin/imprimir/") || p.startsWith("/admin/arquivo/")) {
      const quem = authed(req);
      /* Impressão é dado pessoal saindo do sistema em papel: entra na
         auditoria. A foto do aluno (/admin/arquivo) não — ela carrega sozinha
         a cada tela aberta e viraria ruído. */
      if (quem && p.startsWith("/admin/imprimir/")) auditoria.acompanhar(req, res, p, quem, ipDoCliente(req));
      if (gestao.imprimir(req, res, p, quem)) return;
    }

    if (p === "/admin" || p === "/admin/") {
      res.writeHead(200, { "Content-Type": MIME[".html"], "Cache-Control": "no-store",
        "X-Robots-Tag": "noindex, nofollow", "Content-Security-Policy": CSP_PAINEL });
      return res.end(fs.readFileSync(path.join(ROOT, "admin", "index.html")));
    }
    /* ======================================================================
       O QUE NUNCA É SERVIDO

       A lista antiga cobria só /data, /src e o server.js. Ficavam acessíveis
       pela web coisas que não são página: dotfiles (o /.git inteiro, com todo
       o histórico), scripts de operação e arquivos de banco.

       Na auditoria do BemEstar, um `deploy.sh` servido em HTTP 200 entregava o
       nome do serviço, o usuário do systemd e o caminho da aplicação — mapa
       pronto para quem estivesse sondando. Por isso o bloqueio é por PASTA e
       por EXTENSÃO, e não por uma lista de nomes.
       ====================================================================== */
    const dirProibido = /^\/(data|src|backups|node_modules|gestao|\.[^/]+)(\/|$)/i;
    const extProibida = /\.(sh|bash|service|env|conf|ini|sql|db|db-wal|db-shm|pem|key|crt|backup|old|orig|swp|tmp|log|md)$/i;
    /* E, acima da lista do que é proibido, a lista do que é PERMITIDO (1.21.0).
       A de proibidos deixava passar qualquer .js da raiz que não se chamasse
       server ou db: testar.js, testar-gestao.js (com a senha inicial dentro),
       backup.js, limitador.js — e as pastas docs/ (a documentação técnica, com
       a arquitetura de segurança) e ci/ (a regra do sudo da entrega). Lista de
       proibidos esquece o arquivo criado amanhã; lista de permitidos, não. */
    const primeiro = p.split("/")[1] || "";
    const lugarPublico = p === "/" || ARQUIVOS_PUBLICOS.has(p) || PASTAS_PUBLICAS.has(primeiro);
    if (!lugarPublico || dirProibido.test(p) || extProibida.test(p) || /(^|\/)(server|db)\.js$/i.test(p) ||
        /(^|\/)\.[^/]+$/.test(p) || /(^|\/)package(-lock)?\.json$/i.test(p)) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      return res.end("404");
    }

    let file = path.normalize(path.join(ROOT, decodeURIComponent(p)));
    if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end("403"); }
    if (p === "/") file = path.join(ROOT, "index.html");
    else if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
    if (!fs.existsSync(file)) { res.writeHead(404, { "Content-Type": "text/plain" }); return res.end("404"); }
    /* Conta só PÁGINA, não imagem nem CSS: senão um acesso viraria dezenas.
       Fica aqui, no ponto em que o arquivo já foi resolvido — antes disso não
       se sabe se a URL era mesmo uma página. */
    if (path.extname(file) === ".html") trackVisit(req, p);
    /* ENTREGA EM FLUXO, E POR FAIXA (1.33.0).

       Até aqui era readFileSync + res.end: o arquivo INTEIRO na memória a cada
       pedido, e o cabeçalho Range ignorado. Para vídeo isso quebrava três
       coisas ao mesmo tempo (o mesmo defeito medido no Kenósis):

       · o vídeo não deixava AVANÇAR — sem resposta por faixa, o navegador
         marca a mídia como não-pulável e a barra volta para o 0;
       · no iPhone ele provavelmente nem TOCAVA — o Safari pede bytes=0-1
         antes de tudo e recusa vídeo de quem responde 200 com o arquivo
         inteiro;
       · e a capa tirada do vídeo saía PRETA: toda busca caía no segundo 0.

       Sem contar a memória: um vídeo de 120 MB com dez pessoas assistindo
       eram 1,2 GB carregados de uma vez. Agora o arquivo sai em fluxo, do
       disco para a rede, com Content-Length; e "bytes=ini-fim" recebe 206
       com o pedaço pedido. Pedido de várias faixas numa vez (raro) recebe o
       arquivo inteiro com 200, o que a norma permite. */
    const tipo = MIME[path.extname(file)] || "application/octet-stream";
    const tam = fs.statSync(file).size;
    const faixa = /^bytes=([0-9]*)-([0-9]*)$/.exec(String(req.headers.range || ""));
    const envia = (ini, fim) => {
      const fluxo = fs.createReadStream(file, { start: ini, end: fim });
      /* erro no meio do caminho (arquivo trocado durante a entrega): fecha
         a resposta em vez de deixar a conexão pendurada */
      fluxo.on("error", () => { if (!res.headersSent) res.writeHead(500); res.end(); });
      fluxo.pipe(res);
    };
    if (faixa && (faixa[1] !== "" || faixa[2] !== "")) {
      let ini, fim;
      if (faixa[1] === "") { ini = Math.max(0, tam - Number(faixa[2])); fim = tam - 1; }   // "bytes=-500": os últimos 500
      else { ini = Number(faixa[1]); fim = faixa[2] === "" ? tam - 1 : Math.min(Number(faixa[2]), tam - 1); }
      if (!(ini <= fim) || ini >= tam) {
        res.writeHead(416, { "Content-Range": `bytes */${tam}`, "Accept-Ranges": "bytes" });
        return res.end();
      }
      res.writeHead(206, { "Content-Type": tipo, "Content-Length": fim - ini + 1,
        "Content-Range": `bytes ${ini}-${fim}/${tam}`, "Accept-Ranges": "bytes" });
      if (req.method === "HEAD") return res.end();
      return envia(ini, fim);
    }
    res.writeHead(200, { "Content-Type": tipo, "Content-Length": tam, "Accept-Ranges": "bytes" });
    if (req.method === "HEAD") return res.end();
    if (tam === 0) return res.end();
    envia(0, tam - 1);
  } catch (e) { json(res, 500, { error: e.message }); }
/* Escuta só no localhost: quem fala com o mundo é o nginx. Sem isto, o painel
   ficaria acessível por http://IP:5186/admin/ — sem HTTPS, com o cookie de
   sessão trafegando em claro e sem nenhum dos cabeçalhos que o proxy aplica.
   Para expor direto (ambiente sem proxy), rode com HOST=0.0.0.0 */
}).listen(PORT, process.env.HOST || "127.0.0.1", () => {
  console.log(`\n  Forms Fitness — site + gerenciador v${APP_VERSION}`);
  console.log(`  · Site:   http://localhost:${PORT}/`);
  console.log(`  · Painel: http://localhost:${PORT}/admin/`);
  console.log(`  · Banco:  ${DRIVER_NOME}${DRIVER_AVISO ? "  ⚠ " + DRIVER_AVISO : ""}`);
  /* Depois do listen, nunca antes: o backup não pode atrasar o site subir. */
  agendarBackups(BACKUP_CFG);

  /* ---------------------------------------- pedido de republicação (1.28.0)
     QUEM ESCREVE AS PÁGINAS GERADAS É ESTE PROCESSO, e é isso que resolve o
     problema. O deploy roda como `deploy`; o serviço, como root. Os arquivos
     que o "Publicar" cria nascem do serviço e pertencem a root — então o
     `node server.js --publicar` do deploy morria com EACCES logo no primeiro
     deles, e o site ficava com as páginas do REPOSITÓRIO (o conteúdo da
     máquina de quem desenvolve) até alguém entrar no painel e clicar.

     Agora o deploy só deixa um bilhete em data/ — pasta em que ele escreve —, e
     quem republica é o serviço ao subir, com a identidade de sempre. É o mesmo
     desenho que já instala o esquema do banco: quem instala é o serviço.

     Falhar aqui não derruba o site: as páginas anteriores continuam de pé, e o
     bilhete fica para a próxima subida. */
  try {
    const bilhete = path.join(ROOT, "data", ".republicar");
    if (fs.existsSync(bilhete)) {
      publish();
      fs.unlinkSync(bilhete);
      console.log("  · páginas republicadas a pedido da entrega");
    }
  } catch (e) {
    console.error(`  ✖ não consegui republicar as páginas: ${e.message}`);
    console.error("    O site segue com as páginas anteriores. Entre no /admin e clique em Publicar.");
  }
  /* Testa a escrita no boot. Sem isto, um banco somente-leitura só aparece
     quando o cliente tenta salvar algo e nada acontece — e o log fica mudo. */
  try {
    setS("_teste_escrita", String(Date.now()));
    db.prepare("DELETE FROM settings WHERE key='_teste_escrita'").run();
  } catch (e) {
    const usuario = (() => { try { return require("node:os").userInfo().username; } catch { return "root"; } })();
    console.error(`  ✖ BANCO SEM PERMISSÃO DE ESCRITA: ${e.message}`);
    console.error(`    O painel não vai conseguir salvar nada. O processo roda como: ${usuario}`);
    console.error(`    Corrija com: sudo chown -R ${usuario}: "${ROOT}/data" "${ROOT}/assets/img/uploads"`);
  }
  // avisa sem imprimir a senha: em produção este log vai parar no journalctl
  const admin = db.prepare("SELECT senha FROM usuarios WHERE login='admin'").get();
  if (admin && confereSenha("forms-admin", admin.senha))
    console.log(`  ⚠ A senha do usuário "admin" ainda é a padrão. Troque em Minha conta antes de publicar.`);
  console.log("");
});
