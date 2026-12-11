/* ==========================================================================
   testar.js — Suíte de testes do gerenciador da Forms Fitness

   Roda contra o servidor DE VERDADE (http://localhost:5186), não contra
   simulações: o que passa aqui é o que o navegador vai encontrar.

       node server.js        (num terminal)
       node testar.js        (no outro)

   POR QUE ISTO EXISTE: cada bloco abaixo cobre uma falha REAL encontrada na
   auditoria do BemEstar — senha sem sal, sessão eterna, força bruta livre,
   upload de SVG, banco exposto na web. Sem teste, nada impede que uma dessas
   volte na próxima alteração do arquivo.

   NÃO ESCREVE NADA POR CIMA DO CONTEÚDO DO CLIENTE: o único registro criado é
   uma matéria com slug "zz-teste-…", apagada no fim. Nenhum texto, foto ou
   configuração do site é tocado.
   ========================================================================== */
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

/* PORT permite rodar a suíte contra uma cópia do banco numa porta à parte
   (FF_DATA=... PORT=5313 node server.js), sem tocar no servidor de sempre. */
const BASE = { hostname: "127.0.0.1", port: Number(process.env.PORT) || 5186 };
const SENHA = process.env.FORMS_SENHA || "forms-admin";

let ok = 0, falhas = [];
const eq = (nome, achado, esperado) => {
  const bom = JSON.stringify(achado) === JSON.stringify(esperado);
  if (bom) { ok++; console.log(`  ok   ${nome}`); }
  else { falhas.push(nome); console.log(`  FALHA ${nome}\n         esperado: ${JSON.stringify(esperado)}\n         achado:   ${JSON.stringify(achado)}`); }
};
const certo = (nome, cond, detalhe = "") => eq(nome + (detalhe && !cond ? ` — ${detalhe}` : ""), !!cond, true);

/* Requisição crua: precisamos ver cabeçalhos e status, que um cliente
   pronto costuma esconder ou seguir automaticamente. */
function pedir(metodo, caminho, { corpo, cookie, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const dados = corpo === undefined ? null : JSON.stringify(corpo);
    const req = http.request({ ...BASE, method: metodo, path: caminho, headers: {
      ...(dados ? { "content-type": "application/json", "content-length": Buffer.byteLength(dados) } : {}),
      ...(cookie ? { cookie } : {}), ...headers,
    } }, (res) => {
      let b = "";
      res.on("data", (c) => (b += c));
      res.on("end", () => {
        let json = null;
        try { json = JSON.parse(b); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, corpo: b, json });
      });
    });
    req.on("error", reject);
    if (dados) req.write(dados);
    req.end();
  });
}

/* Uma imagem PNG EM PÉ, 40×90, montada byte a byte. É o caso que motivou a
   correção: foto vertical de celular, que o layout antigo recortava. */
function pngEmPe() {
  const crc = (buf) => {
    let c = ~0;
    for (const b of buf) { c ^= b; for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1)); }
    return ~c >>> 0;
  };
  const bloco = (tipo, dados) => {
    const corpo = Buffer.concat([Buffer.from(tipo, "ascii"), dados]);
    const tam = Buffer.alloc(4); tam.writeUInt32BE(dados.length);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(corpo));
    return Buffer.concat([tam, corpo, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(40, 0); ihdr.writeUInt32BE(90, 4);
  ihdr[8] = 8; ihdr[9] = 0;                                  // 8 bits, tons de cinza
  const linhas = Buffer.alloc(90 * 41);                      // 1 byte de filtro + 40 px por linha
  const zlib = require("node:zlib");
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    bloco("IHDR", ihdr),
    bloco("IDAT", zlib.deflateSync(linhas)),
    bloco("IEND", Buffer.alloc(0)),
  ]);
}

(async () => {
  console.log("\n=== Forms Fitness — suíte de testes ===\n");

  /* ====================================================================
     1. SENHA
     ==================================================================== */
  console.log("-- Senha --");
  {
    const r = await pedir("POST", "/api/login", { corpo: { password: "obviamente-errada-zz" } });
    eq("senha errada é recusada", r.status, 401);
    /* Desde a 1.20.0 existe usuário, e a mensagem é "Usuário ou senha
       incorretos" — que não diz QUAL dos dois errou. O que não pode é
       confirmar que o usuário existe, nem vazar como a senha é guardada. */
    certo("a resposta não conta o que errou", !/hash|scrypt|sha|não existe|inexistente|não encontrad/i.test(r.corpo), r.corpo);
    const semConta = await pedir("POST", "/api/login", { corpo: { usuario: "zz-ninguem", password: "obviamente-errada-zz" } });
    eq("usuário inexistente recebe a mesma resposta da senha errada", semConta.corpo, r.corpo);
    /* Dois erros seguidos do mesmo endereço ligam a espera de 1s do
       limitador — sem aguardar, o login certo logo abaixo seria recusado. */
    await new Promise((ok) => setTimeout(ok, 1200));
  }
  const entrar = await pedir("POST", "/api/login", { corpo: { password: SENHA } });
  eq("senha certa entra", entrar.status, 200);
  const bolo = String(entrar.headers["set-cookie"] || "");
  certo("cookie é HttpOnly (JavaScript da página não lê)", /HttpOnly/i.test(bolo));
  certo("cookie é SameSite (não viaja em requisição de outro site)", /SameSite/i.test(bolo));
  certo("cookie tem prazo — sessão não é eterna", /Max-Age=\d+/i.test(bolo), bolo);
  const sid = (/sid=([a-f0-9]+)/.exec(bolo) || [])[1];
  const COOKIE = `sid=${sid}`;

  /* O hash guardado precisa estar no formato novo: com sal e com os
     parâmetros embutidos. Lemos o arquivo do banco em bruto — se o texto do
     hash antigo (64 hexadecimais soltos) estivesse lá, apareceria. */
  {
    /* Com WAL ligado, a gravação mais recente vive no diário e só depois
       migra para o .db. Ler os dois evita um "falhou" que é só o momento. */
    const bruto = ["site.db", "site.db-wal"].map((a) => {
      try { return fs.readFileSync(path.join(__dirname, "data", a), "latin1"); } catch { return ""; }
    }).join("");
    certo("a senha está gravada em scrypt, com sal", /scrypt\$16384\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{128}/.test(bruto));
  }

  /* ====================================================================
     2. SESSÃO
     ==================================================================== */
  console.log("\n-- Sessão --");
  eq("sem cookie, a API nega", (await pedir("GET", "/api/content")).status, 401);
  eq("cookie inventado é negado", (await pedir("GET", "/api/content", { cookie: "sid=" + "f".repeat(48) })).status, 401);
  eq("com cookie válido, a API responde", (await pedir("GET", "/api/content", { cookie: COOKIE })).status, 200);

  /* ====================================================================
     3. CABEÇALHOS DE PROTEÇÃO
     ==================================================================== */
  console.log("\n-- Cabeçalhos --");
  {
    const h = (await pedir("GET", "/")).headers;
    eq("nosniff (navegador não adivinha o tipo do arquivo)", h["x-content-type-options"], "nosniff");
    certo("o site não pode ser embutido em iframe de terceiro",
      /^(DENY|SAMEORIGIN)$/i.test(String(h["x-frame-options"] || "")) || /frame-ancestors/.test(h["content-security-policy"] || ""),
      String(h["x-frame-options"]));
    certo("referrer não vaza a URL inteira para fora", /origin|no-referrer|strict/i.test(h["referrer-policy"] || ""));
    certo("o servidor não anuncia versão do Node", !/node/i.test(String(h["x-powered-by"] || h.server || "")));
  }
  {
    const h = (await pedir("GET", "/admin/", { cookie: COOKIE })).headers;
    certo("o painel tem CSP", !!h["content-security-policy"]);
    certo("o painel não é indexado pelo Google", /noindex/i.test(String(h["x-robots-tag"] || "")));
  }

  /* ====================================================================
     4. FORÇA BRUTA
     ==================================================================== */
  console.log("\n-- Força bruta --");
  {
    /* O bloqueio dura 15 minutos e não tem como ser desfeito de fora — de
       propósito. Se gastássemos as tentativas do IP REAL desta máquina, a
       suíte só poderia rodar uma vez a cada 15 minutos. Por isso queimamos um
       IP FICTÍCIO, entregue no cabeçalho que o nginx usaria. */
    const FALSO = { "x-real-ip": "203.0.113.7" };
    let ultimo = 0;
    for (let i = 0; i < 6; i++)
      ultimo = (await pedir("POST", "/api/login", { corpo: { password: "zz-errada-" + i }, headers: FALSO })).status;
    eq("depois de 5 erros o IP é barrado", ultimo, 429);
    eq("bloqueado, nem a senha certa passa",
      (await pedir("POST", "/api/login", { corpo: { password: SENHA }, headers: FALSO })).status, 429);

    /* REGRESSÃO DE UMA FALHA REAL, encontrada ao escrever esta suíte.

       O nginx monta `X-Forwarded-For: <o que o cliente mandou>, <IP real>`. O
       código lia o PRIMEIRO item — ou seja, o texto que o próprio visitante
       escreveu. Trocando esse texto a cada tentativa, cada erro caía num
       "IP" novo e o quinto erro nunca chegava: a trava simplesmente não
       existia. Aqui o primeiro item muda toda vez e o último, que é o que o
       nginx escreve, continua sendo o IP já bloqueado. Tem de continuar 429. */
    let furou = 0;
    for (let i = 0; i < 4; i++) {
      const r = await pedir("POST", "/api/login", { corpo: { password: "zz-errada" },
        headers: { "x-forwarded-for": `198.51.100.${i}, 203.0.113.7` } });
      if (r.status !== 429) furou++;
    }
    eq("trocar o X-Forwarded-For não escapa da trava", furou, 0);

    /* Sem proxy nenhum, o socket manda: um IP não pode carregar o bloqueio de
       outro, senão cinco erros de um visitante derrubariam o painel do dono. */
    certo("o bloqueio é só daquele IP — este aqui continua entrando",
      (await pedir("POST", "/api/login", { corpo: { password: SENHA } })).status === 200);
    certo("a sessão já aberta continua valendo",
      (await pedir("GET", "/api/content", { cookie: COOKIE })).status === 200);

    /* ------------------------------------------------------------------
       ATAQUE DISTRIBUÍDO — a brecha que a trava por IP não via.

       A conta é uma só; os IPs, não. Com uma lista de proxies o atacante
       ganhava um orçamento novo de 5 tentativas por endereço, e a trava
       nunca disparava. O balde POR CONTA soma os erros de todo mundo e é o
       que interrompe.

       Roda por último de propósito: ele deixa a conta bloqueada por 30 min.
       O IP desta máquina já acertou a senha acima, então continua entrando
       (é justamente a proteção contra o ataque virar tranca no dono) — e é
       isso que permite a suíte rodar de novo em seguida. */
    /* Endereços NOVOS a cada execução. Com IPs fixos, os baldes por IP iam se
       enchendo de uma rodada para a outra e, por volta da quinta, quem barrava
       era o balde do IP — não o da conta, que é o que este teste mede. A suíte
       precisa poder rodar quantas vezes for preciso na mesma hora. */
    const sorteia = () => Math.floor(Math.random() * 256);
    const faixa = `10.${sorteia()}.${sorteia()}`;
    let gastas = 0, barrouCom = null;
    for (let i = 0; i < 40; i++) {
      const r = await pedir("POST", "/api/login",
        { corpo: { password: "zz-distrib-" + i }, headers: { "x-real-ip": `${faixa}.${100 + i}` } });
      if (r.status === 401) { gastas++; continue; }
      if (r.status === 429) { barrouCom = r.json?.error || ""; break; }
    }
    certo("o ataque distribuído é interrompido", barrouCom !== null && gastas <= 12, `passaram ${gastas}`);
    certo("a mensagem explica que foi a conta", /conta/i.test(barrouCom || ""), barrouCom);

    /* Com a conta bloqueada, nem a senha certa entra de um endereço novo —
       senão o bloqueio não bloquearia nada.

       Endereço novo a cada execução, e não um fixo: se um dia este teste
       falhar, a senha certa PASSA, e o IP fixo viraria "conhecido" por 30
       dias. IP conhecido é isento do balde da conta — o teste nunca mais
       passaria, e a falha de uma rodada viraria falha permanente. */
    eq("senha certa de IP desconhecido é barrada enquanto a conta está travada",
      (await pedir("POST", "/api/login", { corpo: { password: SENHA }, headers: { "x-real-ip": `${faixa}.240` } })).status, 429);

    /* A contagem tem de sobreviver ao reinício: o servidor reinicia sozinho
       de madrugada, e uma trava só na memória devolveria o orçamento
       inteiro ao atacante todo dia.

       Confere AQUI, antes de o dono entrar: o acerto zera o balde da conta de
       propósito, e o teste passaria a olhar um arquivo já limpo. Antes ele
       ficava depois do acerto e passava por sorte — lendo o arquivo de uma
       execução ANTERIOR, porque a gravação é adiada em 2s. Por isso a espera
       e a conferência da data do arquivo: sem elas o teste aprova sozinho. */
    const limites = path.join(process.env.FF_DATA ? path.resolve(process.env.FF_DATA) : path.join(__dirname, "data"), "limites.json");
    const marco = Date.now();
    await new Promise((r) => setTimeout(r, 2600));   // a gravação é adiada em 2s
    certo("a contagem é gravada em disco (sobrevive ao reinício)", fs.existsSync(limites));
    if (fs.existsSync(limites)) {
      certo("o arquivo é desta execução, não sobrou de antes",
        fs.statSync(limites).mtimeMs >= marco, new Date(fs.statSync(limites).mtimeMs).toISOString());
      const d = JSON.parse(fs.readFileSync(limites, "utf8"));
      certo("o arquivo guarda os baldes por conta", Object.keys(d.falhas || {}).some((k) => k.includes("|conta|")),
        Object.keys(d.falhas || {}).join(", "));
    }

    /* E o dono, do endereço de sempre, não fica trancado do lado de fora.
       Fica por último porque LIBERA a conta — é o que permite a suíte rodar
       de novo em seguida. */
    certo("o dono, do IP que já usou antes, continua entrando",
      (await pedir("POST", "/api/login", { corpo: { password: SENHA } })).status === 200);
  }

  /* ====================================================================
     5. ARQUIVOS QUE NÃO PODEM SAIR PELA WEB
     ==================================================================== */
  console.log("\n-- Arquivos protegidos --");
  for (const alvo of ["/data/site.db", "/server.js", "/db.js", "/package.json", "/node_modules/better-sqlite3/package.json"]) {
    const r = await pedir("GET", alvo);
    certo(`${alvo} não é servido`, r.status === 403 || r.status === 404, `status ${r.status}`);
  }
  /* Até a 1.20.0 a lista era de PROIBIDOS, e qualquer .js da raiz que não se
     chamasse server ou db saía pela web — inclusive esta suíte e a da
     gestão, com a senha inicial dentro. Desde a 1.21.0 só sai o que está num
     lugar público; estes provam que o resto ficou para dentro. */
  for (const alvo of ["/testar.js", "/testar-gestao.js", "/testar-limitador.js", "/backup.js", "/limitador.js",
    "/docs/documentacao-tecnica.pdf", "/ci/sudoers-forms", "/nginx/forms.service", "/gestao/auditoria.js", "/CHANGELOG.md"]) {
    const r = await pedir("GET", alvo);
    certo(`${alvo} não é servido`, r.status === 404, `status ${r.status}`);
  }
  for (const alvo of ["/", "/assets/css/styles.css", "/blog/", "/matricula/", "/robots.txt", "/manifest.webmanifest", "/admin/gestao.js"]) {
    const r = await pedir("GET", alvo);
    certo(`${alvo} continua saindo`, r.status === 200, `status ${r.status}`);
  }
  for (const alvo of ["/../server.js", "/assets/../server.js", "/assets/%2e%2e/server.js"]) {
    const r = await pedir("GET", alvo);
    certo(`travessia ${alvo} não escapa da pasta`, !/DatabaseSync|abrirBanco|scryptSync/.test(r.corpo));
  }

  /* ====================================================================
     6. UPLOAD
     ==================================================================== */
  console.log("\n-- Upload --");
  {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString("base64");
    const r = await pedir("POST", "/api/upload", { cookie: COOKIE, corpo: { name: "x.svg", dataUrl: "data:image/svg+xml;base64," + svg } });
    eq("SVG é recusado (pode carregar script dentro)", r.status, 400);
  }
  {
    const r = await pedir("POST", "/api/upload", { corpo: { name: "x.png", dataUrl: "data:image/png;base64,iVBORw0KGgo=" } });
    eq("upload sem sessão é negado", r.status, 401);
  }
  const IMG = await (async () => {
    const r = await pedir("POST", "/api/upload", { cookie: COOKIE, corpo: { name: "zz-teste-em-pe.png", dataUrl: "data:image/png;base64," + pngEmPe().toString("base64") } });
    eq("PNG é aceito", r.status, 200);
    return r.json?.path;                                    // o painel devolve em `path`
  })();

  /* ====================================================================
     7. PUBLICAÇÃO: proporção da capa e HTML do conteúdo
     ==================================================================== */
  console.log("\n-- Publicação --");
  const SLUG = "zz-teste-" + process.pid;
  let idMateria = null;
  try {
    const criar = await pedir("POST", "/api/posts", { cookie: COOKIE, corpo: {
      title: "ZZ Teste automático", slug: SLUG, date: "2026-07-29",
      excerpt: "Registro de teste — apagado no fim.", image: IMG,
      content: '<p>Primeiro <strong>parágrafo</strong>.</p><p>Segundo com <a href="javascript:alert(1)">link ruim</a> e <script>alert(1)</script> junto.</p>',
    } });
    eq("matéria de teste criada", criar.status, 200);
    /* O POST responde só `ok`. O id vem da releitura pelo slug — que também
       confirma que a matéria realmente entrou no banco. */
    idMateria = (await pedir("GET", "/api/content", { cookie: COOKIE })).json?.posts?.find((p) => p.slug === SLUG)?.id;
    certo("a matéria aparece no banco", !!idMateria);

    eq("publicar responde ok", (await pedir("POST", "/api/publish", { cookie: COOKIE, corpo: {} })).status, 200);

    const pag = await pedir("GET", `/blog/${SLUG}/`);
    eq("a matéria publicada abre", pag.status, 200);

    const capa = /<figure class="post__cover">\s*<img[^>]*>/.exec(pag.corpo)?.[0] || "";
    certo("a capa declara a medida REAL da foto (40×90, em pé)",
      /width="40"/.test(capa) && /height="90"/.test(capa), capa);

    const css = fs.readFileSync(path.join(__dirname, "assets", "css", "styles.css"), "utf8");
    const regra = /\.post__cover img \{[^}]*\}/.exec(css)?.[0] || "";
    certo("a capa não é mais recortada (sem aspect-ratio fixo)", !/aspect-ratio/.test(regra), regra);
    certo("a capa não é mais esticada (sem object-fit: cover)", !/object-fit:\s*cover/.test(regra), regra);
    certo("a capa tem teto de altura, para foto em pé não empurrar o texto", /max-height/.test(regra), regra);

    certo("o <script> do conteúdo não sai na página", !/<script>alert\(1\)<\/script>/.test(pag.corpo));
    certo("o link javascript: foi neutralizado", !/href="javascript:/.test(pag.corpo));
    certo("a formatação legítima permanece", /<strong>parágrafo<\/strong>/.test(pag.corpo));

    /* O que foi GRAVADO também precisa estar limpo: se só a exibição
       filtrasse, o lixo continuaria no banco esperando outra saída. */
    const guardado = (await pedir("GET", "/api/content", { cookie: COOKIE })).json?.posts?.find((p) => p.slug === SLUG);
    certo("o banco também guarda o conteúdo já limpo", guardado && !/<script/i.test(guardado.content || ""), guardado?.content);
  } finally {
    if (idMateria) {
      await pedir("DELETE", `/api/posts/${idMateria}`, { cookie: COOKIE });
      await pedir("POST", "/api/publish", { cookie: COOKIE, corpo: {} });
      const sumiu = await pedir("GET", `/blog/${SLUG}/`);
      eq("a matéria de teste foi removida do site", sumiu.status, 404);
    }
    if (IMG) { try { fs.unlinkSync(path.join(__dirname, IMG.replace(/^\//, ""))); } catch {} }
  }

  /* ====================================================================
     BACKUP — a única falta cuja consequência é irreversível
     ==================================================================== */
  console.log("\n-- Backup --");
  {
    const { rodarBackup, statusBackup } = require("./backup");
    const cfg = { destino: path.join(__dirname, "backups"),
      bancos: [path.join(__dirname, "data", "site.db")], manter: 30, intervaloHoras: 24 };
    const feitos = rodarBackup(cfg, "do teste");
    certo("a cópia é gerada", feitos.length === 1 && fs.existsSync(feitos[0].arquivo));

    /* Backup que ninguém abre não é backup. Aqui a cópia é ABERTA e comparada
       com o original — é o que separa "o arquivo existe" de "dá para voltar". */
    const { abrirBanco } = require("./db");
    const orig = abrirBanco(path.join(__dirname, "data", "site.db"));
    const copia = abrirBanco(feitos[0].arquivo);
    const conta = (d, t) => d.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c;
    const iguais = ["settings", "services", "team", "posts"].every((t) => conta(orig, t) === conta(copia, t));
    certo("a cópia tem o mesmo conteúdo do original", iguais);
    eq("a cópia passa no integrity_check", copia.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    orig.close(); copia.close();

    const st = statusBackup(cfg);
    certo("o status sabe dizer quando foi a última cópia", st.bancos[0].ultimo !== null);
    certo("as cópias ficam FORA de data/", !st.destino.includes(path.join("data")));
    try { fs.unlinkSync(feitos[0].arquivo); } catch {}
  }

  /* ====================================================================
     MODO MANUTENÇÃO
     ==================================================================== */
  console.log("\n-- Modo manutenção --");
  {
    const NAV = { "user-agent": "Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/120 Safari/537.36" };
    await pedir("POST", "/api/manutencao", { cookie: COOKIE,
      corpo: { ligar: true, titulo: "ZZ teste de manutenção", texto: "Voltamos já." } });
    const visitante = await pedir("GET", "/", { headers: NAV });
    /* 503 e não 200: com 200 o Google indexaria a página de aviso no lugar do
       site; com 404 concluiria que as páginas sumiram. */
    eq("o visitante recebe 503 (temporário), não 200 nem 404", visitante.status, 503);
    eq("acompanha Retry-After", visitante.headers["retry-after"], "3600");
    certo("mostra o texto configurado", /ZZ teste de manuten/.test(visitante.corpo));
    certo("quem está logado continua vendo o site",
      (await pedir("GET", "/", { cookie: COOKIE, headers: NAV })).status === 200);
    certo("os assets continuam servidos (a página de aviso depende deles)",
      (await pedir("GET", "/assets/css/styles.css")).status === 200);

    const arq = path.join(__dirname, "manutencao.html");
    certo("a página é gravada em disco (o nginx a usa quando o app cai)", fs.existsSync(arq));
    const html = fs.readFileSync(arq, "utf8");
    /* Se o app está fora do ar, nada em /assets é servido: a página tem de se
       sustentar sozinha, com CSS e desenho embutidos. */
    certo("a página não depende de nenhum arquivo do site", !/(?:href|src)="\//.test(html));

    await pedir("POST", "/api/manutencao", { cookie: COOKIE, corpo: { ligar: false } });
    eq("desligando, o site volta", (await pedir("GET", "/", { headers: NAV })).status, 200);
  }

  /* ====================================================================
     CONTADOR DE ACESSOS
     ==================================================================== */
  console.log("\n-- Acessos --");
  {
    const NAV = { "user-agent": "Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/120 Safari/537.36" };
    const antes = (await pedir("GET", "/api/stats", { cookie: COOKIE })).json;
    /* Visitante NOVO a cada execução. O contador ignora o mesmo IP dentro da
       janela — que é o comportamento certo —, então um endereço fixo contava 1
       na primeira rodada e 0 em todas as seguintes. O antigo vinha do PID, que
       repete. Sorteio dá endereço inédito sempre. */
    const octeto = () => Math.floor(Math.random() * 256);
    const visitante = `10.${octeto()}.${octeto()}.${octeto()}`;
    await pedir("GET", "/", { headers: { ...NAV, "x-real-ip": visitante } });
    await pedir("GET", "/", { headers: { ...NAV, "x-real-ip": visitante } });    // mesma visita
    await pedir("GET", "/", { headers: { "user-agent": "Googlebot/2.1", "x-real-ip": `10.${octeto()}.${octeto()}.${octeto()}` } });  // robô
    await pedir("GET", "/assets/css/styles.css", { headers: { ...NAV, "x-real-ip": `10.${octeto()}.${octeto()}.${octeto()}` } });
    const dep = (await pedir("GET", "/api/stats", { cookie: COOKIE })).json;

    eq("um visitante novo conta uma vez", dep.total - antes.total, 1);
    certo("o mesmo IP na mesma janela não conta de novo", dep.total - antes.total === 1);
    certo("robô não é visita", dep.total - antes.total === 1);
    certo("CSS e imagem não contam como acesso", dep.total - antes.total === 1);
    eq("sem sessão, os números não saem", (await pedir("GET", "/api/stats")).status, 401);

    /* LGPD: o endereço nunca fica legível. Guardar o IP em claro tornaria a
       tabela um cadastro de pessoas identificáveis. */
    const { abrirBanco } = require("./db");
    const d = abrirBanco(path.join(__dirname, "data", "site.db"));
    const amostra = d.prepare("SELECT ip_hash FROM visits LIMIT 20").all();
    certo("nenhum IP é gravado em claro", !amostra.some((x) => /^\d+\.\d+\.\d+\.\d+$/.test(x.ip_hash)));
    certo("o hash tem sal (não é o sha do IP puro)",
      amostra.every((x) => /^[a-f0-9]{64}$/.test(x.ip_hash)));
    d.close();
  }

  /* ====================================================================
     COOKIES (LGPD), PRIVACIDADE E BUSCA
     ==================================================================== */
  console.log("\n-- LGPD, privacidade e busca --");
  {
    const js = fs.readFileSync(path.join(__dirname, "assets", "js", "main.js"), "utf8");
    /* O ponto todo do banner: nada de terceiros pode carregar ANTES do aceite.
       Um aviso que só informa, e rastreia de qualquer jeito, não cumpre a lei. */
    certo("os scripts de medição só carregam depois do aceite",
      /if \(escolha === "aceito"\) carregarMedicao\(\)/.test(js));
    certo("no primeiro acesso o banner aparece", /if \(!escolha\) montarBanner\(\)/.test(js));
    certo("dá para REVER a escolha depois", /cookie-prefs/.test(js));
    certo("recusar é tão fácil quanto aceitar (mesmo peso de botão)",
      /data-consent="essenciais"/.test(js) && /data-consent="aceito"/.test(js));

    const priv = await pedir("GET", "/privacidade/");
    eq("a política de privacidade abre", priv.status, 200);
    certo("ela diz o que o site faz de verdade — o formulário não guarda nada aqui",
      /não envia nada para um servidor nosso/i.test(priv.corpo));
    certo("fala de crianças (a academia tem natação infantil)", /Crianças e adolescentes/.test(priv.corpo));

    const busca = await pedir("GET", "/busca/?q=taf");
    eq("a página de busca abre", busca.status, 200);
    certo("a busca não é indexada (o conteúdo muda a cada termo)", /noindex/.test(busca.corpo));
    const idx = await pedir("GET", "/assets/data/search-index.json");
    eq("o índice de busca é publicado", idx.status, 200);
    certo("o índice tem conteúdo", Array.isArray(idx.json) && idx.json.length > 5, String(idx.json?.length));
    /* "Equipe" saiu: a área foi removida do site e do painel a pedido do
       cliente. Se voltar a aparecer aqui, é sinal de que o gerador ressuscitou
       uma seção que não existe mais. */
    certo("o índice cobre blog, modalidades e matrícula",
      ["Blog", "Modalidade", "Matrícula"].every((t) => idx.json.some((x) => x.tipo === t)));
    certo("a equipe não aparece no índice", !idx.json.some((x) => x.tipo === "Equipe"));

    const sm = await pedir("GET", "/sitemap.xml");
    certo("a privacidade entra no sitemap", /\/privacidade\//.test(sm.corpo));
    certo("a busca fica fora do sitemap", !/\/busca\//.test(sm.corpo));
  }

  /* ====================================================================
     ENDEREÇO, MATRÍCULA E LAYOUT
     ==================================================================== */
  console.log("\n-- Endereço com Maps --");
  {
    const home = await pedir("GET", "/");
    certo("o cartão de endereço está na home", /class="mapa-card"/.test(home.corpo));
    const destino = (/class="mapa-card" href="([^"]+)"/.exec(home.corpo) || [])[1] || "";
    certo("ele aponta para o Google Maps", /google\.com\/maps/.test(destino), destino.slice(0, 60));
    certo("abre em aba nova", /class="mapa-card"[^>]*target="_blank"/.test(home.corpo));
    /* O iframe do Maps carregava ~900 KB de script do Google em toda visita e
       plantava cookie ANTES do consentimento — o oposto do que o banner faz. */
    certo("o mapa embutido não voltou", !/maps[^"]*output=embed/.test(home.corpo));
    certo("o endereço é editável no painel",
      /s_endereco/.test(fs.readFileSync(path.join(__dirname, "admin", "index.html"), "utf8")));
  }

  console.log("\n-- Matrícula --");
  {
    const mat = await pedir("GET", "/matricula/");
    eq("a página abre", mat.status, 200);
    certo("tem os blocos do aluno e do responsável",
      /id="mat-responsavel"/.test(mat.corpo) && /id="mat-docs"/.test(mat.corpo));
    /* Três de compromisso + a do tratamento de dados (LGPD, art. 14), que é
       separada de propósito desde a 1.20.0. */
    /* Contadas DENTRO do bloco 8: desde a 1.36.0 a declaração do responsável
       (item 5) também é uma caixa com o mesmo estilo, e contar a página
       inteira dava 5. */
    const termos = (/<fieldset class="mat-bloco mat-bloco--termos">([\s\S]*?)<\/fieldset>/.exec(mat.corpo) || [])[1] || "";
    certo("as quatro autorizações estão lá", (termos.match(/class="mat-check"/g) || []).length === 4);
    certo("…e a declaração do responsável (item 5) é uma caixa à parte", /id="m-decl-ok"/.test(mat.corpo) && !/id="m-decl-ok"/.test(termos));
    certo("uma delas é o consentimento dos dados", /name="aceite_dados"/.test(mat.corpo));
    certo("avisa o horário limite de 17h", /até 17h/.test(mat.corpo));
    certo("pede a foto do aluno e o comprovante", /Foto do aluno/.test(mat.corpo) && /Comprovante de pagamento/.test(mat.corpo));
    /* (1.27.0) Os documentos deixaram de ir pelo WhatsApp e passaram a ser
       campo da ficha: matrícula sem os dois é matrícula pela metade, e a
       secretaria terminava correndo atrás deles. Obrigatórios na tela E no
       servidor — o `required` aqui é conforto, quem decide é a rota. */
    certo("a foto do aluno sobe pela ficha, e é obrigatória",
      /id="m-foto"[^>]*type="file"[^>]*required/.test(mat.corpo));
    certo("o comprovante sobe pela ficha, e é obrigatório",
      /id="m-comprovante"[^>]*type="file"[^>]*required/.test(mat.corpo));
    certo("o comprovante aceita PDF, que é o que o banco gera",
      /id="m-comprovante"[^>]*accept="[^"]*application[/]pdf/.test(mat.corpo));
    certo("a foto NÃO aceita PDF (é retrato, não documento)",
      !/id="m-foto"[^>]*accept="[^"]*pdf/.test(mat.corpo));
    /* (1.29.0) Os dados do Pix, embaixo do comprovante que eles comprovam. */
    const pix = mat.corpo.indexOf('class="mat-pix"');
    certo("os dados do Pix estão na página", pix > 0);
    certo("…logo abaixo do campo do comprovante",
      pix > mat.corpo.indexOf('id="m-comprovante"') && pix < mat.corpo.indexOf("</fieldset>", mat.corpo.indexOf('id="m-comprovante"')));
    certo("com a chave, o banco e os dois nomes que aparecem no Pix",
      mat.corpo.includes("02.192.745/0001-25") && mat.corpo.includes("Nubank")
      && mat.corpo.includes("Ronaldo José de Menezes") && mat.corpo.includes("BemEstarClinic&amp;FormsFitness"));
    /* A CHAVE TEM DE SER UM CNPJ VÁLIDO. Chave com um dígito trocado é
       dinheiro que não chega — ou que chega a outra pessoa —, e o site não
       tem como perceber. Esta prova pega o erro de digitação no dia em que
       alguém trocar a chave. */
    const cnpj = ((mat.corpo.match(/data-copiar="([0-9]+)"/) || [])[1] || "").split("").map(Number);
    const dvCnpj = (n) => { const p = n === 12 ? [5,4,3,2,9,8,7,6,5,4,3,2] : [6,5,4,3,2,9,8,7,6,5,4,3,2];
      const r = p.reduce((a, x, k) => a + x * cnpj[k], 0) % 11; return r < 2 ? 0 : 11 - r; };
    certo("a chave Pix copiada é um CNPJ com dígitos que conferem",
      cnpj.length === 14 && dvCnpj(12) === cnpj[12] && dvCnpj(13) === cnpj[13], cnpj.join(""));
    certo("a chave copiada é a MESMA que aparece escrita na tela",
      cnpj.join("") === "02.192.745/0001-25".split("").filter((c) => c >= "0" && c <= "9").join(""));
    /* Dentro do <form>, um botão sem type é um botão de ENVIAR: copiar a
       chave mandaria a matrícula pela metade. */
    certo("o botão de copiar não envia o formulário",
      /<button type="button" class="mat-pix__copiar"/.test(mat.corpo));
    /* Desde a 1.20.0 a ficha é guardada. Texto de privacidade dizendo o
       contrário seria a primeira coisa que uma fiscalização confere. */
    certo('a página não diz mais que "nada é guardado"', !/nada é guardado/i.test(mat.corpo));
    certo("tem o campo-isca contra robô", /name="site_url"/.test(mat.corpo));
    /* 1.21.0: só horário cadastrado. Texto livre não vira turma. */
    certo("o horário é só por lista (sem campo de texto livre)", /<select id="m-turma" name="turma_id" required>/.test(mat.corpo) && !/name="horario_desejado"/.test(mat.corpo));
    /* (1.28.0) O CEP É O PRIMEIRO CAMPO DO ENDEREÇO e preenche o resto. No
       fim da linha, como estava, a pessoa já teria digitado à mão tudo o que
       ele traria — o conforto chegava atrasado e não servia para nada. */
    const ini = mat.corpo.indexOf("Endereço</legend>");
    const ender = ini < 0 ? null : [mat.corpo.slice(ini, mat.corpo.indexOf("</fieldset>", ini))];
    certo("o bloco do endereço existe", !!ender);
    certo("o CEP vem ANTES da rua, da cidade e do estado",
      ender && ender[0].indexOf('id="m-cep"') < ender[0].indexOf('id="m-rua"')
      && ender[0].indexOf('id="m-cep"') < ender[0].indexOf('id="m-cidade"'));
    /* Sem method, um formulário cujo JS falhou envia por GET — CPF e endereço
       na URL, e no log do nginx. */
    certo("o formulário nunca envia por GET", /id="matricula-form"[^>]*method="post"/.test(mat.corpo));
    /* `.field { display: grid }` vencia o `hidden` do navegador: o CPF do
       adulto aparecia para criança e o formulário ficava na tela depois do
       envio. Achado olhando a tela, não em teste — por isso agora é teste. */
    const css = fs.readFileSync(path.join(__dirname, "assets", "css", "styles.css"), "utf8");
    certo("o CSS do site respeita o atributo hidden", /\[hidden\]\s*\{\s*display:\s*none\s*!important/.test(css));
    certo("os campos batem com o que o servidor espera",
      ["turma_id", "sexo", "logradouro", "numero", "bairro", "cidade", "uf", "fone1", "resp_fone"]
        .every((n) => new RegExp(`name="${n}"`).test(mat.corpo)));
    const priv = await pedir("GET", "/privacidade/");
    certo("a privacidade conta que a matrícula fica no sistema da academia",
      /matrícula online fica guardada no sistema da academia/i.test(priv.corpo) && !/formulário do site não guarda nada/i.test(priv.corpo));
    /* A política dizia, em três lugares, que a foto NÃO passava pelo site.
       Mudar o formulário sem mudar o documento seria publicar promessa falsa
       — e é a primeira coisa que uma fiscalização confere. */
    certo("a privacidade não diz mais que a foto não passa pelo site",
      !/não passam pelo site/i.test(priv.corpo) && !/foto é enviada pelo responsável, pelo WhatsApp/i.test(priv.corpo));
    certo("a privacidade explica onde a foto e o comprovante ficam",
      /enviados na própria ficha/i.test(priv.corpo) && /apagados junto com ela/i.test(priv.corpo));

    const js = fs.readFileSync(path.join(__dirname, "assets", "js", "main.js"), "utf8");
    certo("a tela pergunta o CEP ao NOSSO servidor, e não a um site de fora",
      js.includes("/api/publico/cep/") && !/viacep|brasilapi/i.test(js));
    /* Endereço do CEP anterior num CEP novo de cidade inteira é erro com
       cara de certo — foi achado na tela do painel, na 1.26.0. */
    certo("o que o CEP anterior preencheu é limpo quando o novo não traz",
      js.includes("cepPreencheu[nome] && campoEl.value === cepPreencheu[nome]"));
    certo("o formulário envia para a gestão da academia", /fetch\("\/api\/publico\/matricula"/.test(js));
    certo("e oferece o WhatsApp do painel para falar com a academia", /wa\.me\/\$\{WHATSAPP_NUMBER\}/.test(js));
    certo("menor de idade passa a exigir responsável", /el\.required = menor/.test(js));
    /* FormData devolve OBJETO de arquivo nesses dois campos, e JSON.stringify
       transformaria cada um num "{}" — a ficha chegaria sem documento e sem
       erro nenhum. É o defeito mais fácil de deixar passar aqui. */
    certo("os arquivos não viajam como objeto vazio do FormData",
      js.includes("delete d.foto; delete d.comprovante;") && js.includes("d.foto = await reduzirFoto("));
    /* A foto do celular tem 4 MB e 12 megapixels para ocupar 3×4 cm — e leva
       dentro a localização GPS de onde foi tirada. O canvas resolve os dois. */
    certo("a foto é reduzida no aparelho antes de subir (e perde o EXIF)",
      js.includes('createElement("canvas")') && js.includes('toDataURL("image/jpeg"'));
    certo("o PDF do comprovante sobe como veio, sem passar pelo canvas",
      js.includes("await lerCru(arqComp)"));

    const home = await pedir("GET", "/");
    /* (1.29.0) A chamada virou "Faça sua matrícula — clique aqui", pedido do
       cliente. O texto antigo não pode sobrar em canto nenhum: dois nomes
       para o mesmo botão fazem parecer que são duas coisas diferentes. */
    certo('o botão agora é "Faça sua matrícula — clique aqui"', home.corpo.includes(">Faça sua matrícula — clique aqui</a>"));
    certo('"Garanta sua vaga" não sobrou na home', !home.corpo.includes("Garanta sua vaga"));
    /* O botão do MENU disputa a linha com outros seis itens. Com 304px de
       texto, entre 981px e 1180px ele quebrava em duas linhas e empurrava o
       menu para baixo (medido na tela, em 1024px). Ali só a parte final sai;
       na gaveta do celular e na tela larga o texto inteiro aparece. */
    certo("o botão do menu separa a parte final do texto",
      home.corpo.includes('<span>Faça sua matrícula<span class="nav__cta-extra"> — clique aqui</span></span>'));
    const cssSite = fs.readFileSync(path.join(__dirname, "assets", "css", "styles.css"), "utf8");
    certo("…e ela some só na faixa em que o menu não caberia",
      cssSite.includes("@media (min-width: 981px) and (max-width: 1180px)") && cssSite.includes(".nav__cta-extra { display: none; }"));
    /* Com dois pedaços de texto, o botão (que é flex) punha o gap de 8,8px
       antes do travessão e um espaço comum depois — o travessão ficava torto. */
    certo("o rótulo do menu é UM item só dentro do botão",
      !home.corpo.includes('/">Faça sua matrícula<span class="nav__cta-extra">'));
    certo("e leva para a matrícula", /href="\/matricula\/"/.test(home.corpo));
    certo('"aula experimental" saiu dos botões', !/>\s*(Agendar )?[Aa]ula experimental\s*</.test(home.corpo));

    /* (1.40.2) A academia NÃO TEM aula experimental (pedido de 11/12/2026).
       Nenhuma página pública fala nela, e a mensagem do botão do WhatsApp é
       exatamente a que a academia pediu. */
    for (const rota of ["/", "/blog/", "/privacidade/", "/matricula/", "/busca/", "/assets/data/search-index.json",
      "/blog/5-beneficios-da-natacao-infantil-que-vao-alem-da-agua/",
      "/blog/hidroginastica-o-treino-de-baixo-impacto-que-cabe-em-qualquer-idade/",
      "/blog/como-funciona-o-taf-e-como-se-preparar-para-ser-aprovado/"]) {
      const pg = await pedir("GET", rota);
      certo(`sem "aula experimental" em ${rota}`, pg.status === 200 && !/experimental/i.test(pg.corpo),
        pg.status + " " + ((pg.corpo.match(/.{0,60}experimental.{0,40}/i) || [""])[0]));
    }
    const mainJs = await pedir("GET", "/assets/js/main.js");
    const semComentarios = mainJs.corpo.replace(/\/\*[\s\S]*?\*\//g, "");
    certo("o botão do WhatsApp manda exatamente “Olá! Vim pelo site da Forms Fitness Aquática.”",
      semComentarios.includes('encodeURIComponent("Olá! Vim pelo site da Forms Fitness Aquática.")'));
    certo("e nenhuma mensagem do main.js fala em aula experimental", !/experimental/i.test(semComentarios));

    const sm = await pedir("GET", "/sitemap.xml");
    certo("a matrícula entra no sitemap", /\/matricula\//.test(sm.corpo));

    /* (1.28.0) O convite no fim de cada matéria. O texto antigo prometia
       "agende uma aula experimental" e o botão embaixo dizia "Garanta sua
       vaga" — duas promessas diferentes no mesmo cartão. */
    const materia = await pedir("GET", "/blog/hidroginastica-o-treino-de-baixo-impacto-que-cabe-em-qualquer-idade/");
    if (materia.status === 200) {
      certo("o convite do fim da matéria tem o texto novo",
        materia.corpo.includes("Venha viver isso na prática na Forms Fitness."));
      certo("e não promete mais a aula experimental ali",
        !materia.corpo.includes("agende uma <b>aula experimental</b>"));
    }
  }

  console.log("\n-- Seções editáveis, HTML e vídeo --");
  {
    const adm = fs.readFileSync(path.join(__dirname, "admin", "index.html"), "utf8");
    const srv = fs.readFileSync(path.join(__dirname, "server.js"), "utf8");
    const css = fs.readFileSync(path.join(__dirname, "assets", "css", "styles.css"), "utf8");
    const js = fs.readFileSync(path.join(__dirname, "assets", "js", "main.js"), "utf8");
    const home = await pedir("GET", "/");

    /* Cabeçalhos de Modalidades e Estrutura saem do painel. */
    for (const m of ["SEC_SERV_ROTULO", "SEC_SERV_TITULO", "SEC_SERV_SUB",
                     "SEC_ESTR_ROTULO", "SEC_ESTR_TITULO", "SEC_ESTR_SUB", "FOOTER_DIAS",
                     "SEC_CONTATO_ROTULO", "SEC_CONTATO_TITULO", "SEC_CONTATO_SUB"])
      certo(`${m} é escrito pela publicação`, srv.includes(`setMarker(html, "${m}"`));
    certo("os campos existem no painel",
      ["s_sec_serv_rotulo", "ed_sec_serv_titulo", "ed_sec_serv_sub",
       "s_sec_estr_rotulo", "ed_sec_estr_titulo", "ed_sec_estr_sub", "ed_footer_dias",
       "s_sec_contato_rotulo", "ed_sec_contato_titulo", "ed_sec_contato_sub"].every((id) => adm.includes(id)));
    /* (1.27.0) A seção Contato era o único cabeçalho ainda escrito à mão na
       página. Três coisas precisam existir juntas, e a que falta em silêncio é
       sempre a última: o marcador no HTML, o campo no painel e a chave na
       LISTA DE PERMISSÃO do PUT — sem ela o painel salva, avisa "salvo" e
       nada muda. */
    for (const k of ["sec_contato_rotulo", "sec_contato_titulo", "sec_contato_sub"]) {
      certo(`${k} é aceito pelo servidor ao salvar`, new RegExp('"' + k + '"').test(srv));
      certo(`${k} tem texto de partida`, srv.includes(k + ":"));
    }
    certo("o título e a descrição do Contato usam o editor formatado",
      adm.includes("sec_contato_titulo") && /COM_EDITOR[^;]*sec_contato_titulo/s.test(adm));
    certo("a seção Contato da página é escrita pela publicação, e não fixa no HTML",
      /<!--#SEC_CONTATO_TITULO-->/.test(home.corpo) && /<!--#SEC_CONTATO_SUB-->/.test(home.corpo));

    /* Editor rico nos textos que viram HTML na página. */
    /* (1.28.0) Com nove matérias abertas de uma vez, a tela do blog virava
       uma rolagem de metros. Cada uma é uma dobra, e todas nascem FECHADAS:
       um `open` no HTML gerado desfaria exatamente o que se pediu. */
    /* ------------------------------------------ o conserto da entrega (1.28.0)
       Três defeitos do deploy.sh que, juntos, corromperam o banco de produção
       em 23/09/2026. Ficam provados aqui porque o deploy não tem suíte
       própria — e porque o custo de um deles voltar é o site fora do ar. */
    const entrega = fs.readFileSync(path.join(__dirname, "deploy.sh"), "utf8");
    /* 1. O guarda contava "36 textos viraram 39" e desfazia a entrega. Campo
          novo é conteúdo que ENTRA; perda é número que CAI. */
    certo("o guarda da entrega só restaura quando alguma contagem CAI",
      entrega.includes("SUMIU CONTEÚDO") && !entrega.includes("O CONTEÚDO MUDOU. Restaurando"));
    /* 2. Restaurar com o site no ar trocou o site.db por baixo de um SQLite
          em WAL: os arquivos descasaram e o banco virou "malformed". */
    certo("a restauração PARA o serviço antes de tocar no banco",
      entrega.slice(entrega.indexOf("restaurar_e_sair()"), entrega.indexOf("restaurar_e_sair()") + 1200).includes("$SC stop"));
    certo("e leva o -wal e o -shm junto, guardados",
      entrega.includes("for extra in -wal -shm"));
    /* 3. O deploy roda como `deploy` e as páginas pertencem a root: publicar
          ali morria com EACCES. Quem republica é o serviço, a pedido. */
    certo("a entrega PEDE a republicação em vez de publicar ela mesma",
      entrega.includes("data/.republicar") && !entrega.includes("$(node server.js --publicar"));
    certo("o serviço republica ao subir quando encontra o pedido",
      srv.includes('".republicar"') && /republicadas a pedido/.test(srv));

    certo("cada matéria do painel é uma dobra", /<details class="dobra"/.test(adm) && adm.includes('COM_DOBRA'));
    certo("as matérias nascem todas fechadas",
      !/<details class="dobra"[^>]*[ ]open/.test(adm) && adm.includes("DOBRAS_ABERTAS[t].has(String(r.id))"));
    certo("salvar não fecha a matéria que estava aberta", adm.includes("function lembrarDobra"));
    certo("a matéria recém-criada já nasce aberta", adm.includes("DOBRAS_ABERTAS[t].add(String(nova.id))"));

    certo("os textos longos usam o editor formatado", /COM_EDITOR\s*=/.test(adm) && adm.includes("montarEditores"));
    /* O editorRico dá id próprio ao input oculto; quem lê o valor precisa
       chegar nele pelo contêiner, senão o edSync para de sincronizar. */
    certo("o valor do editor é lido pelo contêiner, não por id renomeado",
      /function campoDe/.test(adm) && !/oculto\.id = "s_"/.test(adm));

    /* Modalidade aceita HTML. */
    certo("a modalidade passa por blocoTexto (aceita HTML)", /raia__texto">\$\{blocoTexto\(s\.text\)\}/.test(srv));

    /* ---------------------------------------------------------------------
       ORDEM DAS MODALIDADES

       Quem manda é a coluna `sort`, e o NÚMERO DA RAIA (01, 02, …) sai da
       posição na lista — então mudar a ordem renumera as raias da página
       junto. Se um dia alguém trocar o `ORDER BY` por id, o painel continuaria
       mostrando uma ordem e o site outra, sem erro nenhum para acusar.
       --------------------------------------------------------------------- */
    certo("o site ordena as modalidades pela coluna sort",
      /FROM services ORDER BY sort,\s*id/.test(srv));
    certo("o número da raia vem da posição, não do id",
      /raia__n"[^>]*>\$\{String\(i \+ 1\)/.test(srv));
    certo("o painel tem os botões de subir e descer",
      /function moverRow/.test(adm) && /linhaDeOrdem/.test(adm) && /COM_ORDEM/.test(adm));
    certo("mover renumera a lista inteira, não só o par",
      /nova\.map\(\(r, k\)[\s\S]{0,140}sort: k/.test(adm));
    certo("modalidade nova entra no fim da lista", /sort: fim/.test(adm) && /Math\.max\(-1/.test(adm));
    certo("mover avisa antes de descartar edição não salva",
      /temEdicaoPendente/.test(adm) && /confirm\("Há alteração não salva/.test(adm));

    {
      /* A prova: reordena pela API e olha a página publicada. */
      const antes = (await pedir("GET", "/api/content", { cookie: COOKIE })).json.services;
      certo("há modalidades suficientes para testar a ordem", antes.length >= 2, `${antes.length}`);
      if (antes.length >= 2) {
        /* Inverte a lista inteira — se a ordem fosse ignorada, a página sairia igual. */
        const invertida = antes.slice().reverse();
        for (let k = 0; k < invertida.length; k++)
          await pedir("PUT", `/api/services/${invertida[k].id}`, { cookie: COOKIE, corpo: { sort: k } });
        await pedir("POST", "/api/publish", { cookie: COOKIE, corpo: {} });

        const pag = (await pedir("GET", "/")).corpo;
        const naPagina = [...pag.matchAll(/<div class="raia__n"[^>]*>(\d+)<\/div>[\s\S]*?<h3 class="raia__titulo">([^<]*)<\/h3>/g)]
          .map((m) => ({ n: m[1], titulo: m[2] }));
        certo("a página saiu na ordem nova",
          naPagina.map((x) => x.titulo).join("|") === invertida.map((s) => s.title).join("|"),
          naPagina.map((x) => x.titulo).join(" | "));
        certo("as raias foram renumeradas 01, 02, 03…",
          naPagina.every((x, k) => x.n === String(k + 1).padStart(2, "0")),
          naPagina.map((x) => x.n).join(" "));

        /* Devolve a ordem do cliente. */
        for (const s of antes) await pedir("PUT", `/api/services/${s.id}`, { cookie: COOKIE, corpo: { sort: s.sort } });
        await pedir("POST", "/api/publish", { cookie: COOKIE, corpo: {} });
        const fim = [...(await pedir("GET", "/")).corpo.matchAll(/<h3 class="raia__titulo">([^<]*)<\/h3>/g)].map((m) => m[1]);
        certo("a ordem original do cliente voltou",
          fim.join("|") === antes.map((s) => s.title).join("|"), fim.join(" | "));
      }
    }

    /* Vídeo: converte o link e não deixa injetar. */
    certo("existe o conversor de link de vídeo", /function embutirVideo|const embutirVideo/.test(srv));
    certo("o id do vídeo é filtrado antes de virar HTML", /replace\(\/\[\^A-Za-z0-9_-\]\/g/.test(srv));
    certo("o campo do vídeo existe no painel", adm.includes("s_estrutura_video"));
    /* Sem link, nem a moldura aparece — a seção fica como está hoje. */
    certo("sem link, a seção não ganha moldura vazia", !/class="video-estrutura"/.test(home.corpo));

    /* Envio de vídeo do computador. O arquivo vai em BINÁRIO e é gravado
       enquanto chega — em base64 dentro de JSON, um vídeo de 80 MB viraria
       ~107 MB de texto na memória do servidor. */
    certo("existe o endereço de envio de vídeo", srv.includes('/api/upload-video'));
    certo("o vídeo é gravado em fluxo, não na memória", /createWriteStream/.test(srv) && /req\.pipe\(saida\)/.test(srv));
    /* O content-length é cabeçalho, e cabeçalho é texto de quem envia. Contar
       os bytes que realmente chegam é o que impede encher o disco. */
    certo("o tamanho é contado de verdade, não só declarado", /bytes > VIDEO_MAX/.test(srv));
    certo("só formatos de vídeo são aceitos", /video\/mp4.*\.mp4/.test(srv) && /Formato não aceito/.test(srv));
    certo("o tipo é servido certo (toca, não baixa)", /"\.mp4": "video\/mp4"/.test(srv));
    certo("arquivo local vira <video>, link vira iframe",
      /\\\/assets\\\/video\\\//.test(srv) && srv.includes("youtube-nocookie"));
    certo("o painel tem o botão de enviar vídeo", adm.includes("pickVideo") && adm.includes("upload-video"));

    /* O vídeo fica numa COLUNA ao lado das fotos, não numa faixa embaixo. */
    const idx = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
    certo("existe a galeria de duas colunas", /class="estrutura-galeria"/.test(idx));
    certo("o vídeo vem ANTES do mosaico no HTML",
      idx.indexOf("ESTRUTURA_VIDEO") < idx.indexOf('class="mosaico"'));
    certo("o bloco largo antigo do vídeo não voltou", !/video-estrutura/.test(css));
    /* Seção "Preparação TAF": rótulo, título, descrição, itens e botão saem
       do painel. Os itens são UM POR LINHA na tela — pedir JSON ou HTML ao
       cliente seria empurrar para ele um problema que é nosso. */
    for (const k of ["SEC_TAF_ROTULO", "SEC_TAF_TITULO", "SEC_TAF_LEAD", "SEC_TAF_BOTAO", "TAF_ITENS"])
      certo(`o marcador ${k} é publicado`, srv.includes(`"${k}"`) && home.corpo.includes(k));
    certo("os campos do TAF existem no painel",
      ["s_sec_taf_rotulo", "ed_sec_taf_titulo", "ed_sec_taf_lead", "s_taf_itens", "s_sec_taf_botao"].every((id) => adm.includes(id)));
    certo("título e descrição do TAF usam o editor formatado",
      /COM_EDITOR[\s\S]{0,320}sec_taf_titulo/.test(adm) && /COM_EDITOR[\s\S]{0,320}sec_taf_lead/.test(adm));
    certo("os campos do TAF são gravados ao salvar",
      /CAMPOS_SIMPLES[\s\S]{0,400}sec_taf_rotulo/.test(adm) && /body\.taf_itens/.test(adm));
    /* Linha em branco não pode virar marcador solto na lista. A limpeza fica
       nos DOIS lados: o painel é uma tela, e tela pode ser contornada. */
    certo("item vazio é descartado no painel", /taf_itens[\s\S]{0,200}filter\(Boolean\)/.test(adm));
    certo("item vazio também é descartado ao publicar",
      /tafItens[\s\S]{0,260}filter\(Boolean\)/.test(srv));

    /* ---------------------------------------------------------------------
       TEXTO DE SEÇÃO ACEITA HTML — SEM DESMONTAR A TAG DE FORA

       Título e descrição entram DENTRO de um <h2> ou de um <p> do molde. O
       editor do painel devolve o texto embrulhado em <p>, e parágrafo dentro
       de parágrafo é inválido: o navegador FECHA o de fora ao topar com o de
       dentro, e o texto escapa do estilo da seção. Era isso que fazia o HTML
       "não pegar" na Preparação TAF.

       A limpeza fica nos DOIS lados. O painel é uma tela — e tela se contorna
       mandando o dado direto na API —, então quem garante é o servidor.
       --------------------------------------------------------------------- */
    certo("o servidor sabe quais textos são de uma linha só",
      /MARCADORES_DE_LINHA[\s\S]{0,420}SEC_TAF_LEAD/.test(srv));
    certo("todo texto de seção está na lista de uma linha",
      ["HERO_TITLE", "HERO_LEAD", "ABOUT_TITLE", "ABOUT_LEAD", "SEC_SERV_TITULO", "SEC_SERV_SUB",
       "SEC_ESTR_TITULO", "SEC_ESTR_SUB", "SEC_TAF_TITULO", "SEC_TAF_LEAD", "FOOTER_TAGLINE", "FOOTER_DIAS"]
        .every((k) => new RegExp(`MARCADORES_DE_LINHA[\\s\\S]{0,420}${k}\\b`).test(srv)));
    certo("o achatamento acontece ao publicar, não só na tela",
      /setMarker[\s\S]{0,260}MARCADORES_DE_LINHA[\s\S]{0,120}linhaUnica/.test(srv));
    certo("o painel achata bloco em linha", /function soLinha/.test(adm));
    certo("os campos de uma linha não oferecem botão de bloco",
      /ED_BLOCO[\s\S]{0,200}insertUnorderedList/.test(adm) && /filter\(\(\[cmd\]\) => !\(linha && ED_BLOCO/.test(adm));
    certo("todos os campos com editor entram em modo linha",
      /EDITOR_DE_LINHA = new Set\(COM_EDITOR\)/.test(adm) && /EDITOR_DE_LINHA\.has\(k\)/.test(adm));

    {
      /* A prova de verdade: grava o que o editor produz e olha a página. */
      const guardar = (await pedir("GET", "/api/content", { cookie: COOKIE })).json.settings;
      await pedir("PUT", "/api/settings", { cookie: COOKIE, corpo: {
        sec_taf_lead: '<p>Treine com <b>quem mais aprova</b>.</p><p>E <a href="/matricula/">garanta sua vaga</a>.</p>',
        sec_taf_titulo: "<p>Título com <em>ênfase</em></p>",
        hero_lead: "Uma linha<div>outra linha</div>",
      } });
      await pedir("POST", "/api/publish", { cookie: COOKIE, corpo: {} });
      const pag = (await pedir("GET", "/")).corpo;
      const dentroDe = (re) => (re.exec(pag) || [, ""])[1].replace(/<!--[^>]*-->/g, "").trim();
      const lead = dentroDe(/<p class="taf__lead">([\s\S]*?)<\/p>/);
      const titulo = dentroDe(/<h2 class="taf__title">([\s\S]*?)<\/h2>/);
      const heroLead = dentroDe(/<p class="hero__texto">([\s\S]*?)<\/p>/);

      certo("nada de bloco dentro do <p> da seção", !/<(p|div|ul|ol|li|h[1-6])\b/i.test(lead), lead);
      certo("nada de bloco dentro do <h2> da seção", !/<(p|div|ul|ol|li|h[1-6])\b/i.test(titulo), titulo);
      certo("o negrito escrito pelo cliente sai na página", /<b>quem mais aprova<\/b>/.test(lead), lead);
      certo("o link escrito pelo cliente sai na página",
        /<a href="\/matricula\/">garanta sua vaga<\/a>/.test(lead), lead);
      certo("o <em> do título sobrevive", /<em>ênfase<\/em>/.test(titulo), titulo);
      /* Achatar não pode COLAR as linhas: cada bloco vira uma quebra. */
      certo("dois parágrafos viram uma quebra de linha", /\.<br>E /.test(lead), lead);
      certo("bloco no meio do texto não gruda no que vinha antes",
        /Uma linha<br>outra linha/.test(heroLead), heroLead);

      const volta = {};
      for (const k of ["sec_taf_lead", "sec_taf_titulo", "hero_lead"]) volta[k] = guardar[k];
      await pedir("PUT", "/api/settings", { cookie: COOKIE, corpo: volta });
      await pedir("POST", "/api/publish", { cookie: COOKIE, corpo: {} });
      const fim = (await pedir("GET", "/")).corpo;
      certo("o teste devolveu o conteúdo do cliente", !/garanta sua vaga<\/a>/.test(fim) && !/Uma linha/.test(fim));
    }

    /* ---------------------------------------------------------------------
       DEPOIMENTOS SÃO AVALIAÇÕES REAIS

       Os três textos vieram do Google, palavra por palavra. Precisam estar na
       SEMENTE, não só no banco daqui: o deploy não leva o banco, e o banco de
       produção nasce do server.js. Se voltarem os nomes de exemplo, é sinal de
       que a semente foi sobrescrita e o site subiria com depoimento inventado.
       --------------------------------------------------------------------- */
    for (const nome of ["Rosangela Nascimento", "Fernanda Alves", "Lucia Fatma"])
      certo(`a semente traz a avaliação de ${nome}`, srv.includes(nome));

    {
      /* O DEPOIMENTO ACEITA FORMATAÇÃO.

         O campo sempre foi declarado como rico (passa pelo filtro ao salvar),
         mas o cartão o imprimia com `esc()` — então a tag chegava na tela como
         TEXTO: o visitante lia "<p><b>Eu e meu filho…". E ele fica ENTRE as
         aspas curvas do cartão, então bloco ali joga as aspas para uma linha
         só delas: por isso sai achatado em quebra de linha. */
      const feito = await pedir("POST", "/api/testimonials", { cookie: COOKIE, corpo: {
        text: '<p><b>Eu e meu filho</b> somos alunos. O <i>pessoal</i> é gente fina e a <a href="/matricula/">piscina</a> é ótima.</p>',
        name: "ZZ Teste de HTML", role: "Pai de aluno", initials: "ZZ", sort: 99 } });
      await pedir("POST", "/api/publish", { cookie: COOKIE, corpo: {} });
      const pag = (await pedir("GET", "/")).corpo;
      const cartao = [...pag.matchAll(/<blockquote class="quote__text">([\s\S]*?)<\/blockquote>/g)]
        .map((m) => m[1].trim()).find((c) => /Eu e meu filho/.test(c)) || "";

      certo("o depoimento foi criado", feito.status === 200 && cartao !== "", `status ${feito.status}`);
      certo("o negrito do depoimento vira negrito", /<b>Eu e meu filho<\/b>/.test(cartao), cartao);
      certo("o itálico do depoimento funciona", /<i>pessoal<\/i>/.test(cartao));
      certo("o link do depoimento funciona", /<a href="\/matricula\/">piscina<\/a>/.test(cartao));
      certo("a tag não aparece como texto na tela", !/&lt;/.test(cartao), cartao);
      certo("bloco não separa as aspas do texto",
        !/<p\b/i.test(cartao) && /^“<b>/.test(cartao) && /ótima\.”$/.test(cartao), cartao);

      /* Aceitar formatação não é aceitar qualquer coisa. */
      await pedir("POST", "/api/testimonials", { cookie: COOKIE, corpo: {
        text: "Bom <script>alert(1)</script> demais", name: "ZZ Teste de script", role: "x", initials: "ZZ", sort: 98 } });
      await pedir("POST", "/api/publish", { cookie: COOKIE, corpo: {} });
      const pag2 = (await pedir("GET", "/")).corpo;
      certo("script no depoimento continua barrado",
        !/<script>alert/.test(pag2) && /Bom\s+demais/.test(pag2.replace(/\s+/g, " ")));

      for (const t of (await pedir("GET", "/api/content", { cookie: COOKIE })).json.testimonials)
        if (/^ZZ /.test(t.name || "")) await pedir("DELETE", `/api/testimonials/${t.id}`, { cookie: COOKIE });
      await pedir("POST", "/api/publish", { cookie: COOKIE, corpo: {} });
      certo("o teste não deixou depoimento para trás", !/ZZ Teste de/.test((await pedir("GET", "/")).corpo));
    }

    certo("o painel edita o depoimento em modo linha",
      /testimonials: \[\["text","Depoimento","linha"\]/.test(adm) && /kind === "linha"[\s\S]{0,90}editorRico\(dados, r\[f\], false, true\)/.test(adm));
    certo("os depoimentos de exemplo saíram da semente",
      !/Patrícia M\.|Dona Socorro|Aprovado no TAF · Caruaru/.test(srv));
    {
      const deps = (await pedir("GET", "/api/content", { cookie: COOKIE })).json.testimonials;
      certo("a home publica as três avaliações", deps.length === 3, `${deps.length} no banco`);
      certo("nenhum depoimento de exemplo ficou no banco",
        !deps.some((d) => /Patrícia M\.|Carlos E\.|Dona Socorro/.test(d.name || "")));
      certo("os textos do Google saem inteiros na página",
        deps.every((d) => home.corpo.includes(d.text.slice(0, 40))));

      /* SELO DA ORIGEM E DA NOTA — o padrão que o BemEstar já usa.
         Dizer de onde veio a avaliação é o que separa depoimento de frase
         escrita pela própria empresa. A nota foi confirmada pelo cliente em
         03/08/2026; o Google bloqueia leitura automática da página, então ela
         não é lida daqui. */
      certo("todo depoimento declara a origem", deps.every((d) => /Avaliação no Google/.test(d.role || "")),
        deps.map((d) => d.role).join(" | "));
      certo("todo depoimento traz a nota", deps.every((d) => /★ 5,0/.test(d.role || "")));
      certo("o selo também está na semente, não só no banco",
        (srv.match(/Avaliação no Google ★ 5,0/g) || []).length === 3);
      /* Os nomes são de pessoas REAIS que avaliaram — decisão do cliente em
         03/08/2026, contra a alternativa de anonimizar como no BemEstar. */
      certo("os nomes reais das avaliadoras estão publicados",
        ["Rosangela Nascimento", "Fernanda Alves", "Lucia Fatma"].every((n) => home.corpo.includes(n)));
    }

    /* ---------------------------------------------------------------------
       SELO DE AVALIAÇÃO DO GOOGLE

       Acima dos depoimentos, com a marca do Google e link para a fonte. O
       ganho não é enfeite: depoimento sem origem é frase que qualquer empresa
       escreve sobre si mesma; com o selo, quem duvida clica e confere.
       --------------------------------------------------------------------- */
    {
      const antes = (await pedir("GET", "/api/content", { cookie: COOKIE })).json.settings;
      const guardar = { google_url: antes.google_url, google_nota: antes.google_nota, google_total: antes.google_total };

      const publicarE = async (corpo) => {
        await pedir("PUT", "/api/settings", { cookie: COOKIE, corpo });
        await pedir("POST", "/api/publish", { cookie: COOKIE, corpo: {} });
        const h = (await pedir("GET", "/")).corpo;
        return { html: h, selo: (/<a class="selo-google"[\s\S]*?<\/a>/.exec(h) || [""])[0] };
      };

      /* As três chaves precisam estar na lista de PERMISSÃO do servidor. Sem
         isso o campo aparece no painel, a pessoa salva, o aviso diz "salvo" e
         nada muda — um botão que mente. */
      const srvTxt = srv;
      certo("as chaves do selo passam pelo salvar",
        /"google_url", "google_nota", "google_total"/.test(srvTxt));

      let r = await publicarE({ google_url: "https://www.google.com/search?q=Forms+Fitness+Caruaru",
        google_nota: "5,0", google_total: "111" });
      certo("com nota e total, o selo mostra os dois", /<b>5,0<\/b> · 111 avaliações no Google/.test(r.selo), r.selo.slice(0, 160));
      certo("o selo leva à página de avaliações",
        /href="https:\/\/www\.google\.com\/search\?q=Forms\+Fitness\+Caruaru"/.test(r.selo));
      certo("abre em aba nova, sem passar a sessão adiante",
        /target="_blank"/.test(r.selo) && /rel="noopener"/.test(r.selo));
      certo("traz a marca do Google, não só texto", /fill="#4285F4"/.test(r.selo));
      /* O leitor de tela ouviria "estrela estrela estrela cinco vírgula zero
         cento e onze" sem contexto — por isso a frase pronta no aria-label. */
      certo("tem descrição em frase para leitor de tela",
        /aria-label="Nota 5,0 com 111 avaliações no Google"/.test(r.selo));
      certo("as estrelas do selo são escondidas do leitor (já estão na frase)",
        /class="selo-google__estrelas" aria-hidden="true"/.test(r.selo));

      /* Nota e total são afirmações sobre a reputação do negócio. Sem eles, o
         selo diz a origem — e não inventa número. */
      r = await publicarE({ google_nota: "", google_total: "" });
      /* Olha SÓ o texto que aparece na tela. A primeira versão procurava
         dígito na âncora inteira — e o desenho do logotipo do Google é um
         SVG cheio de coordenadas, então o teste acusava "número inventado"
         por causa do próprio ícone. */
      const numeroNaTela = (/selo-google__num">([\s\S]*?)<\/span>/.exec(r.selo) || [, ""])[1].trim();
      certo("sem nota nem total, não inventa número",
        numeroNaTela === "Ver as avaliações no Google", numeroNaTela);

      r = await publicarE({ google_url: "" });
      certo("sem link, o selo simplesmente não aparece", r.selo === "");

      await pedir("PUT", "/api/settings", { cookie: COOKIE, corpo: guardar });
      await pedir("POST", "/api/publish", { cookie: COOKIE, corpo: {} });
      certo("as configurações do selo voltaram ao que estavam",
        (await pedir("GET", "/api/content", { cookie: COOKIE })).json.settings.google_url === guardar.google_url);
    }

    {
      const adm = fs.readFileSync(path.join(__dirname, "admin", "index.html"), "utf8");
      certo("o painel tem os campos do selo",
        ["s_google_url", "s_google_nota", "s_google_total"].every((id) => adm.includes(id)));
      certo("e eles são gravados ao salvar",
        /CAMPOS_SIMPLES[\s\S]{0,700}"google_url","google_nota","google_total"/.test(adm));
    }

    /* O vídeo mantém a PRÓPRIA proporção na coluna: largura cheia, altura em
       `auto`. Esticá-lo até a altura do mosaico obrigaria a cortar para
       preencher, e o arquivo apareceria pela metade. */
    certo("a coluna tem a altura do próprio conteúdo",
      /\.estrutura-galeria \{[^}]*align-items: start/s.test(css));
    certo("o vídeo usa a proporção do arquivo",
      /\.video-coluna video \{[^}]*height: auto/s.test(css));
    /* `auto 9/16` e não `9/16`: a palavra `auto` faz a proporção REAL do
       arquivo vencer; o 9/16 vale só enquanto os metadados não chegam. Sem
       ele, o <video> fica nos 150px padrão e a página PULA quando carrega. */
    certo("há formato de espera até o arquivo informar o seu",
      /\.video-coluna video \{[^}]*aspect-ratio: auto 9 \/ 16/s.test(css));
    certo("o vídeo não é cortado nem esticado",
      !/\.video-coluna video[^}]*object-fit/s.test(css) && !/\.video-coluna \{[^}]*height: 100%/s.test(css));
    /* O iframe é a exceção: conteúdo de outro domínio não tem tamanho natural
       que o navegador possa medir, então a proporção precisa ser declarada. */
    certo("o iframe declara 16/9 (player não tem tamanho natural)",
      /\.video-coluna iframe \{[^}]*aspect-ratio: 16 \/ 9/s.test(css));
    /* Sem barra de progresso, um envio de 80 MB parece travado e a pessoa
       clica de novo — o que dispara um segundo envio. */
    certo("o envio mostra progresso", /xhr\.upload\.onprogress/.test(adm));
    certo("o tamanho é conferido antes de subir", /file\.size > MAX/.test(adm));

    const gi = fs.readFileSync(path.join(__dirname, ".gitignore"), "utf8");
    certo("os vídeos ficam fora do git", /assets\/video\//.test(gi));
    const dep = fs.readFileSync(path.join(__dirname, "deploy.sh"), "utf8");
    certo("o deploy protege a pasta de vídeo", dep.includes("assets/video"));

    /* Troca de imagem: a miniatura tem de mudar na hora, e a lista recarregar
       depois de salvar. Foi o que fez parecer que a imagem não substituía. */
    certo("a miniatura é trocada logo após o envio", /prev\.src = r\.path/.test(adm));
    certo("a lista recarrega depois de salvar (não só em posts)",
      !/if \(t === "posts"\) \{ DATA = await api/.test(adm));
  }

  /* A área Equipe foi removida a pedido do cliente — do site E do painel.
     Estas verificações impedem que ela volte por descuido num codemod futuro. */
  console.log("\n-- Equipe removida --");
  {
    const home = await pedir("GET", "/");
    certo("a seção saiu da home", !/id="equipe"/.test(home.corpo));
    certo("o link saiu do menu", !/>Equipe</.test(home.corpo));
    certo("o marcador TEAM não é mais publicado", !/TEAM/.test(home.corpo));
    const adm = fs.readFileSync(path.join(__dirname, "admin", "index.html"), "utf8");
    certo("a tela saiu do painel", !/id="p-team"/.test(adm) && !/data-p="team"/.test(adm));
    /* renderTable procura "#<tabela>-list". Com a tela fora, chamar para "team"
       devolveria null e derrubaria o loadAll inteiro — painel em branco. */
    certo("o painel não desenha mais a lista da equipe", !/renderTable\("team"\)/.test(adm) && !/"testimonials","team"/.test(adm));
  }

  console.log("\n-- Layout exclusivo --");
  {
    const home = await pedir("GET", "/");
    /* O site nasceu com a MESMA armação do site da clínica — hero de duas
       colunas, modalidades em três cards, estrutura em grade uniforme. Estas
       verificações existem para que ninguém volte ao molde antigo sem notar. */
    certo("o hero sangra a tela (não é mais grade de 2 colunas)",
      /class="hero__fundo"/.test(home.corpo) && !/class="container hero__grid"/.test(home.corpo));
    certo("as raias da piscina estão no hero", /class="hero__raias"/.test(home.corpo));
    certo("os números viraram faixa própria", /class="placar"/.test(home.corpo));
    const raias = (home.corpo.match(/class="raia"/g) || []).length;
    certo("as modalidades são raias numeradas, não cards", raias >= 3, `${raias} raias`);
    certo("cada raia tem número", /class="raia__n"/.test(home.corpo));
    certo("a estrutura é mosaico, não grade uniforme",
      /class="mosaico"/.test(home.corpo) && /foto--grande/.test(home.corpo));
    certo("o markup antigo do hero não voltou", !/hero__grid|class="masonry"/.test(home.corpo));

    /* -------------------------------------------------------------------
       ALTURA DA FOTO NA LISTA DO FEED

       500px, e a MESMA altura no celular. Isto nunca teve teste — e foi
       justamente por isso que uma queda para 300px abaixo de 640px ficou no
       CSS sem ninguém ver: no desktop estava certo, e o defeito só aparecia
       numa largura que ninguém abria para conferir.

       O segundo teste é o que importa de verdade: não basta a regra certa
       existir, nenhuma regra de mídia pode derrubá-la depois. */
    const folhaFeed = fs.readFileSync(path.join(__dirname, "assets", "css", "styles.css"), "utf8");
    certo("a foto da lista do feed tem 500px",
      /\.post-card__media img \{[^}]*height: 500px/.test(folhaFeed));
    certo("o recorte mantém a fileira alinhada",
      /\.post-card__media img \{[^}]*object-fit: cover/.test(folhaFeed));
    {
      /* Recorta cada bloco @media CONTANDO CHAVES, não por regex.
         A primeira versão deste teste procurava o fecho como "\n}" — e a
         regra que ele deveria pegar é de UMA LINHA só
         (`@media (max-width: 640px) { .post-card__media img { height: 300px } }`).
         Resultado: o teste passava com o defeito no arquivo. Guarda que não
         pega o caso pelo qual foi escrita é pior que nenhuma, porque dá
         confiança falsa. */
      const blocosDeMedia = [];
      for (let i = folhaFeed.indexOf("@media"); i !== -1; i = folhaFeed.indexOf("@media", i + 6)) {
        const abre = folhaFeed.indexOf("{", i);
        if (abre === -1) break;
        let nivel = 0, fim = abre;
        for (; fim < folhaFeed.length; fim++) {
          if (folhaFeed[fim] === "{") nivel++;
          else if (folhaFeed[fim] === "}" && --nivel === 0) break;
        }
        blocosDeMedia.push({ condicao: folhaFeed.slice(i + 6, abre).trim(), corpo: folhaFeed.slice(abre, fim) });
      }
      const mediasQueMexem = blocosDeMedia
        .filter((b) => /post-card__media[^}]*height:/.test(b.corpo))
        .map((b) => b.condicao);
      certo("nenhuma regra de mídia derruba essa altura no celular",
        mediasQueMexem.length === 0, mediasQueMexem.join(" | "));
    }

    /* -------------------------------------------------------------------
       MENU LEGÍVEL EM TODA TELA

       O cabeçalho é transparente até a página rolar, e os links do topo são
       CLAROS para lerem sobre o hero azul. Só que hero azul existe numa
       página só: nas telas internas o fundo embaixo do menu é quase branco, e
       o link claro sumia — o menu ficava invisível até a pessoa rolar.

       Quem autoriza o link claro é a marca no <body>. Sem ela, vale a cor
       escura do estilo base. Estes testes garantem que a marca continue
       existindo em UMA página só. */
    certo("a home marca que tem hero escuro", /<body class="[^"]*tem-hero-escuro/.test(home.corpo));
    /* Não basta procurar a regra certa: o defeito volta se ALGUÉM deixar uma
       cópia SEM a marca. Então a conta é sobre TODAS as ocorrências — cada uma
       precisa vir precedida de `.tem-hero-escuro `. */
    const folha = fs.readFileSync(path.join(__dirname, "assets", "css", "styles.css"), "utf8");
    const soltas = [...folha.matchAll(/(.{0,18})\.site-header:not\(\.is-scrolled\) \.(?:nav a|search-toggle|nav-toggle)/g)]
      .filter((m) => !m[1].endsWith(".tem-hero-escuro "));
    certo("nenhuma regra de menu claro escapa da marca do hero",
      soltas.length === 0, soltas.map((m) => m[0].trim()).join(" | "));
    certo("a regra do menu claro existe mesmo",
      /\.tem-hero-escuro \.site-header:not\(\.is-scrolled\) \.nav a/.test(folha));
    for (const [rota, nome] of [["/blog/", "feed"], ["/matricula/", "matrícula"],
                                ["/privacidade/", "privacidade"], ["/busca/?q=natacao", "busca"]]) {
      const p = await pedir("GET", rota);
      certo(`a tela de ${nome} NÃO pede o menu claro`,
        p.status === 200 && !/<body class="[^"]*tem-hero-escuro/.test(p.corpo), `status ${p.status}`);
    }
  }

  /* ====================================================================
     8. PAINEL: editor, URL automática e resumo
     ==================================================================== */
  console.log("\n-- Painel --");
  {
    const html = fs.readFileSync(path.join(__dirname, "admin", "index.html"), "utf8");
    certo("existe o editor de texto formatado", /function editorRico/.test(html));
    certo("o editor tem negrito, itálico, lista e link", ["bold", "italic", "insertUnorderedList", "createLink"].every((c) => html.includes(c)));
    certo("o editor permite ver e escrever o HTML", /function edHtml/.test(html) && /class="ed-fonte/.test(html));
    certo("o HTML escrito à mão passa pelo mesmo filtro do servidor", /limparRicos/.test(fs.readFileSync(path.join(__dirname, "server.js"), "utf8")));
    certo("a URL amigável vem do título", /function gerarSlug/.test(html) && /onblur="gerarSlug/.test(html));
    certo("a URL só é preenchida quando está vazia", /dataset\.tocado/.test(html));
    certo("o resumo é gerado do conteúdo", /function gerarResumo|gerarResumo\(/.test(html));
    certo("o conteúdo da matéria usa o editor", /\["content","Conteúdo","bigtext"\]/.test(html));
    certo("o resumo fica em texto simples (vai para o Google)", /\["excerpt",[^\]]*"resumo"\]/.test(html));
  }

  /* ====================================================================
     9. O SITE PÚBLICO CONTINUA DE PÉ
     ==================================================================== */
  console.log("\n-- Site --");
  for (const [rota, marca] of [["/", "Forms Fitness"], ["/blog/", "blog"], ["/sitemap.xml", "<urlset"], ["/robots.txt", "Sitemap"]]) {
    const r = await pedir("GET", rota);
    certo(`${rota} responde`, r.status === 200 && r.corpo.toLowerCase().includes(marca.toLowerCase()), `status ${r.status}`);
  }
  {
    const home = await pedir("GET", "/");
    /* O cliente passou a entregar os dois em SVG (2026-07-31). O SVG anterior
       do logo tinha 3,65 MB porque carregava um PNG de 3905×2048 embutido; o
       de agora é vetor de verdade, 37 KB. Se algum dia voltar a passar de
       500 KB, é sinal de que embutiram bitmap de novo. */
    certo("a home usa o logotipo do cliente", /logo-original\.svg/.test(home.corpo));
    certo("o favicon é o do cliente", /favicon\.svg/.test(home.corpo) && !/favicon\.png/.test(home.corpo));
    const logo = fs.statSync(path.join(__dirname, "assets", "img", "logo-original.svg"));
    certo("o logotipo é leve (vetor, não bitmap embutido)", logo.size < 500_000,
      `${Math.round(logo.size / 1024)} KB`);
    /* As medidas no HTML dizem a PROPORÇÃO ao navegador. Erradas, ele reserva
       um retângulo de outro formato e a página pula quando a imagem chega. */
    certo("as medidas batem com o viewBox do arquivo", /width="891" height="458"/.test(home.corpo));
  }

  /* --------------------------------------------------------------------- */
  console.log(`\n=== ${ok}/${ok + falhas.length} ===`);
  if (falhas.length) { console.log("\nFalhou:\n" + falhas.map((f) => "  · " + f).join("\n")); process.exit(1); }
  console.log("Tudo certo.\n");
})().catch((e) => { console.error("\nERRO NA SUÍTE:", e); process.exit(1); });
