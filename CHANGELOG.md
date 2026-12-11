# Changelog — Forms Fitness

Regra: **2ª casa = funcionalidade, 3ª = correção.** A primeira não muda.
(Arquivo criado na 1.17.0 — o histórico anterior vive nas mensagens do git.)

---

## 1.40.2 — 2026-12-11 · A academia não tem aula experimental

Pedido: o botão do WhatsApp mandava "…e quero agendar uma aula experimental", e a academia não
tem aula experimental. Tirada de **todo** o site:

- **Botão flutuante do WhatsApp**: a mensagem agora é só "Olá! Vim pelo site da Forms Fitness
  Aquática."
- **Formulário de contato** (home): o cabeçalho da mensagem deixou de ser "Aula experimental" e
  virou "Contato pelo site — Forms Fitness Aquática"; o botão passou de "Agendar pelo WhatsApp"
  para "Enviar pelo WhatsApp".
- **Subtítulo do Contato**: "Agende sua aula experimental — a primeira braçada é por nossa
  conta" → "Tire suas dúvidas sobre turmas, horários e matrícula — a gente responde pelo WhatsApp."
- **Descrição da home no Google** (meta description), **duas matérias do blog** (natação infantil
  e hidroginástica, que terminavam convidando para a aula experimental), o **título do Contato na
  busca** do site e a **Política de Privacidade** (que chamava o formulário de "formulário de aula
  experimental").
- **No banco de produção**: o subtítulo e as matérias estão gravados no banco, de onde as páginas
  são montadas. Ao subir, o serviço troca essas frases de fábrica (só elas, palavra por palavra)
  e, se trocou alguma, republica as páginas. Sobrou "aula experimental" em outro texto do banco
  (escrito no painel)? O registro do serviço diz onde, para tirar à mão.

---

## 1.40.1 — 2026-11-23 · Cadastro de criança pelo painel: dizer o que falta, e onde

Pedido: "não estão conseguindo cadastrar menor de idade pelo admin". Reproduzido no painel,
digitando como a secretaria: com tudo preenchido, o cadastro salva. O que travava era a
RECUSA, invisível na prática. A ficha de criança exige oito dados do responsável (RG,
órgão emissor, estado civil, profissão, nacionalidade…), a saúde e a pergunta do
acompanhamento. Faltando qualquer um, o servidor respondia com uma frase de quase 200
letras num aviso que sumia em **3 segundos**, e **nenhum campo ficava marcado**. Parecia que
o Salvar não fazia nada.

- **A recusa fica fixa no alto da ficha**, com todos os motivos.
- **Os campos que faltam ou estão errados ficam em vermelho**: o servidor passou a dizer QUAIS
  campos (`campos`), além da frase. Cada um vira um botão na lista que leva até o campo,
  e o vermelho sai quando ele é corrigido.
- **Saúde digitada vale**: quem escrevia "Nenhuma" e salvava sem clicar na opção da lista era
  recusado por "faltou preencher questões de saúde". Agora o texto que é uma opção EXATA da
  lista vira a escolha (no painel e na matrícula pelo site, que usam a mesma lista).
- **Aviso de erro longo dura o tempo de ser lido** (até 20 s, conforme o tamanho), em todo o painel.

---

## 1.40.0 — 2026-11-05 · Criança cadastrada no painel: o termo do responsável fica aceito na academia

Pedido: "pelo admin, quando o aluno é menor de idade, exige assinatura dos pais mas não faz nada".
A matrícula pelo site estava certa. No painel, a ficha de toda criança cadastrada pela secretaria
ficava para sempre em **"Sem termo assinado pelo site — imprima a Ficha"**: uma pendência sem botão
nenhum para resolver. Num cadastro novo, nem o botão Ficha existe ainda.

- **Cadastro novo de criança no painel: o termo já sai aceito.** O responsável está na academia e
  aprovou o cadastro, então a declaração dele fica registrada como **aceita presencialmente**,
  com o nome e o CPF do responsável da ficha, quem da academia cadastrou e quando. Antes de
  salvar, a ficha já diz isso; depois, mostra "✔ Confirmado na academia, com o responsável presente".
- **Ficha antiga de criança sem termo** (balcão de antes, aluno importado): o bloco ganha o botão
  **"Confirmar: responsável presente e de acordo"**. Ele salva a ficha, confere nome e CPF do
  responsável e registra com a data de HOJE e o nome de quem confirmou. Nada é marcado sozinho
  no que já existia, porque seria registrar uma aprovação que ninguém viu.
- **Termo já registrado (pelo site ou na academia) não se troca:** o servidor recusa (409).
- **A Ficha impressa** diz "Confirmada na academia, com o responsável presente…", e não "aceita no
  site". As autorizações da matrícula *online* não são marcadas nesse caso, para o papel não dizer
  que houve matrícula online.
- **Auditoria:** "Confirmou o termo do responsável, presente na academia".

---

## 1.39.0 — 2026-10-29 · O painel aberto o dia inteiro: a sessão não cai mais em silêncio

Pedido: a academia deixa a tela de **Alunos** aberta o dia todo para ver as matrículas em tempo
real, e "depois de muito tempo aberta a tela trava e não deixa mexer em nada".

**A tela não travava: a sessão acabava e a tela continuava desenhada**, recusando cada clique sem
dizer nada. Reproduzido no Chrome: reiniciar o servidor com a tela aberta, clicar em
"+ Novo aluno" → três 401, nenhuma ficha, **nenhum aviso**. Eram três caminhos:

- **Toda entrega deslogava todo mundo.** As sessões moravam num `Map` na memória, e push na
  `main` reinicia o serviço. Agora moram no banco (tabela `sessoes`, criada pelo serviço ao
  subir, junto da gestão). O banco guarda o **hash** do cookie, nunca o cookie.
- **O cookie vencia 12 h depois do LOGIN, mesmo com uso o dia inteiro.** O servidor renovava a
  sessão, mas o navegador jogava o cookie fora. Agora o cookie é renovado a cada uso. O aviso
  em tempo real continua sem renovar nada. **Sair** apaga a sessão e o cookie.
- **Nada avisava quando as 12 h sem uso passavam.** Esse prazo é de propósito, para um painel
  esquecido não ficar dentro do sistema para sempre. Agora o painel **percebe sozinho, sem
  clique**: a conexão do tempo real é recusada, ele confere a sessão e abre **"Sua sessão
  terminou"**.
  - **Por cima de tudo, inclusive de uma ficha aberta.** É um `<dialog>` modal, porque a ficha
    também é modal e deixaria uma tela de login comum por baixo, sem clique.
  - **Avisos:** o título da aba ganha "(sessão encerrada)", e o computador mostra uma
    notificação se a pessoa deixou.
  - **Esc não fecha.**
  - **Depois de entrar de novo:** a ficha continua com o que foi digitado, o tempo real volta e
    a lista se atualiza.
- **Presença renova.** Mexer o mouse, rolar ou digitar com a aba à vista manda um sinal a cada
  10 min, no máximo. Painel sem ninguém na frente continua vencendo nas 12 h.

E o que não travava, mas **calava**:

- **A conexão do tempo real pode morrer sem fechar**, depois de o computador dormir ou de a rede
  trocar. Nada chega e nenhum erro aparece. A batida do servidor (25 s) virou **evento**: antes
  era comentário, que a página não enxerga. Agora um **vigia** reconecta depois de 70 s de
  silêncio e atualiza a lista para recuperar o que chegou no intervalo. Também confere ao
  voltar à aba e quando a rede volta.
- **Leitura com prazo:** pedido de leitura pendurado desiste em 30 s, com aviso. Envio de foto
  e de vídeo fica sem prazo.
- **Nenhum clique morre calado:** erro sem tratamento vira aviso na tela.
- **Teto de avisos:** a caixa de "Nova matrícula" guarda no máximo 30, para não crescer sem fim
  num dia de campanha.

Provas:

- **`testar-painel-aberto.js` (29, nova):** sobe o próprio servidor e o reinicia no meio; apaga
  a sessão com uma ficha aberta e entra de novo digitando; e testa o vigia com e sem batida.
- **4 sabotagens, 4 pegas:**
  - sessões apagadas a cada subida;
  - cookie sem renovar;
  - batida como comentário;
  - o painel da 1.38.1, que derruba 12 itens.
- **As outras suítes:** `testar-gestao.js` (343) e `testar-limitador.js` (31).

## 1.38.1 — 2026-10-26 · Feed: miniatura sem foto de capa; nada some da tela ao criar outra

- **Publicação sem foto de capa** (só vídeos ou só fotos no carrossel) ia ao Feed com a
  miniatura **quebrada**. Agora a capa é a **1ª mídia do carrossel** — e, se for vídeo, o
  quadro tirado dele, com o selo "▶ vídeo". Matéria com **uma** mídia só no carrossel mostra
  essa mídia na página (antes, imagem vazia). Vale para o compartilhamento (og:image) também.
- No painel, **criar outra matéria ou salvar outra** relia o banco e redesenhava a lista, e o
  que estava **digitado e ainda não salvo** nas outras matérias sumia da tela. Agora a tela é
  lida antes e reposta depois.
- Prova: `testar-carrossel.js` (33), que falha com o código anterior.

## 1.38.0 — 2026-10-23 · O termo do responsável na ficha do painel

- Abrindo a ficha de um aluno **menor de idade** no painel (Alunos ▸ Editar / Revisar), aparece
  a seção **"Termo do responsável legal"**, só leitura: quem aceitou, o CPF, a data e a hora
  (no horário de Caruaru), a resposta sobre acompanhamento individualizado e o texto da
  declaração **exatamente como foi aceito** no site.
- Matrícula feita no balcão (ou anterior ao termo no site) mostra o aviso **"Sem termo
  assinado pelo site"** e orienta a imprimir a **Ficha**, que já sai com a declaração e as
  linhas para o responsável assinar.
- A seção some para adulto — e aparece/some sozinha se a data de nascimento for corrigida.

## 1.37.0 — 2026-10-23 · Sem o campo de transtornos; "Sim" para o formulário; declaração com o responsável

- **Saiu o campo "Algum transtorno?"** (site e painel): a pergunta sobre acompanhamento
  individualizado já cobre o que importa. A lista de saúde continua. Fichas que já tinham
  transtornos gravados continuam mostrando o que foi gravado.
- **"Sim" ⇒ o formulário não segue nem envia:** além do botão travado, os itens **6, 7 e 8**
  (contato, foto/pagamento e autorizações) ficam **apagados e travados**. O servidor também
  recusa.
- **"Não" ⇒ todos os campos + a declaração obrigatórios** (como antes, agora com provas para
  cada caso).
- **Nome e CPF da declaração acompanham o responsável do item 4** o tempo todo — preencher ou
  corrigir o item 4 depois de escolher "Não" atualiza a declaração. Se o responsável estiver
  em branco, os campos ficam em branco para preencher ali. Mexeu na declaração à mão, vale o
  que foi digitado.

## 1.36.1 — 2026-10-23 · CI: a suíte principal contava a declaração como autorização

- A entrega parou no passo **"Suíte completa"**: a prova "as quatro autorizações estão lá"
  contava todas as caixas de marcar da página de matrícula, e a **declaração do
  responsável** (1.36.0) usa o mesmo estilo — achava 5. O formulário estava certo;
  a prova agora conta só as do bloco 8 e confere a declaração à parte.

## 1.36.0 — 2026-10-22 · Necessidades do aluno: a pergunta que decide, e a declaração do responsável

Texto e regras da academia (22/10/2026), na matrícula de **menor de idade**:

- No bloco **5 · Saúde do aluno** entrou **"Informações importantes sobre as necessidades
  do aluno"**: *"O(a) aluno(a) possui alguma condição, deficiência ou necessidade
  específica que exija acompanhamento individualizado, supervisão adicional ou suporte
  especializado durante as atividades aquáticas?"* — **Sim / Não** num campo de seleção,
  obrigatório. O texto **Importante** fica logo abaixo, **em destaque e itálico**, à
  vista mesmo antes de responder.
- **"Sim"** → aparece a **mensagem de orientação** da academia (com as instituições
  indicadas: Clínica São Gabriel, Clínica Fisiotrauma, Aquafisio, Acqua Angels) e a
  matrícula **não segue pelo site**. O texto é editável em **Gestão ▸ Configurações**.
- **"Não"** → abre a **Declaração do pai, mãe ou responsável legal**, já com o nome e o
  CPF do responsável (item 4); é preciso marcar *"Declaro que li e estou ciente"*. O CPF
  da declaração tem de ser o do responsável.
- **Foto e pagamento (item 7) só são liberados depois dessa etapa** — até lá, um aviso
  ocupa o lugar dos campos e dos dados do Pix.
- **A trava da 1.35.0 por transtorno SAIU** (ela nunca foi ao ar): bloquear pela
  existência de diagnóstico é o que a Lei Brasileira de Inclusão não admite. Agora quem
  decide é a **necessidade de suporte** que a academia não consegue oferecer, como a
  própria academia definiu. As listas de saúde e transtornos continuam, só para informar.
- A declaração aceita vai gravada na ficha (nome, CPF, hora e as palavras aceitas) e
  sai na **ficha impressa**; na matrícula de balcão, a ficha imprime a declaração com
  linhas para o responsável preencher e assinar.
- No **painel** a pergunta também aparece (obrigatória no cadastro novo de criança),
  mas **não trava**: a secretaria decide depois da conversa.
- Adulto não passa por nada disso.

## 1.35.0 — 2026-10-16 · Saúde e transtornos na matrícula de menor

- Na matrícula de **menor de 18 anos** (site e **+ Novo aluno** do painel) entrou o
  bloco **"Saúde do aluno"**, com dois campos **obrigatórios**:
  **"Alguma questão de saúde?"** e **"Algum transtorno?"**.
- Cada um é uma **lista com busca**: digita-se "asm" e aparece "Asma". Pode-se marcar
  **mais de uma** opção (cada uma vira uma etiqueta com ×). **"Nenhuma" / "Nenhum"** é
  resposta e exclui as demais; **"Outra (especificar)"** abre um campo de texto.
- As listas (33 questões de saúde e 19 transtornos, escolhidos pelo que muda a
  conduta na piscina: asma, convulsão, tubo no ouvido, alergia ao cloro, TEA, TDAH,
  medo de água…) moram num lugar só (`gestao/saude.js`): o site e o painel as
  recebem do servidor, e o servidor recusa o que não é da lista.
- A **ficha impressa** mostra as duas respostas. Ficha antiga continua editável sem
  elas (como o resto da ficha completa).
- **Dado sensível (LGPD):** o texto de autorização do responsável passou a dizer que
  inclui as informações de saúde e que elas servem só à segurança da criança nas aulas.

## 1.34.0 — 2026-10-15 · Várias fotos e vídeos por matéria do Feed (carrossel)

- Cada matéria do Feed aceita **quantas fotos e vídeos quiser**: a capa continua
  sendo a primeira, e o painel ganhou **"Mais fotos e vídeos (carrossel)"**, com
  envio de várias de uma vez, setas para mudar a ordem e × para tirar.
- Com mais de uma mídia, a **página da matéria abre com um carrossel**: setas,
  pontos, contador "2 / 5", setas do teclado e o dedo no celular. Cada mídia
  aparece **inteira**, na proporção dela (foto em pé não é cortada). Trocar de
  slide **pausa o vídeo** que estava tocando.
- Na lista do Feed, o cartão mostra a capa com um **selo** com a quantidade de
  mídias. Matéria de uma mídia só continua exatamente como antes.
- Só entram mídias enviadas pelo painel (fotos reduzidas a 1920 px antes de
  subir); endereço de fora ou `javascript:` é recusado pelo servidor.
- Enviar, mover e tirar mídia **salvam na hora**; depois é só **Publicar**.

## 1.33.0 — 2026-10-09 · Capa do vídeo tirada do próprio vídeo

- Matéria com **vídeo** deixou de ter a capa genérica igual para todas: ao enviar
  o vídeo, o painel **tira uma foto do próprio vídeo** e ela vira a capa — no
  cartão do Feed (com o selo "▶ vídeo"), no **poster** do player da matéria, no
  vídeo da **Estrutura** e na prévia do link no **WhatsApp/redes** (og:image).
- O quadro escolhido não é o primeiro (quase sempre preto): tenta 10%, 25%, 50%
  e 75% do vídeo e fica com o primeiro que não for escuro.
- **Vídeos que já estavam no ar** ganham capa sozinhos na primeira vez que o
  painel é aberto — sem reenviar nada. Depois é só **Publicar**.
- A capa mora **ao lado do vídeo** (abc.mp4 → abc.jpg): trocar o vídeo troca a
  capa, e o deploy já preserva a pasta. Vídeo que o navegador não abre fica com a
  capa genérica, como antes.
- **Vídeo agora é entregue por faixa (HTTP Range)**: dá para **avançar** na barra
  do vídeo (antes voltava para o 0), o **iPhone** passa a tocar, e o arquivo sai
  em fluxo do disco em vez de inteiro na memória a cada visita.
- O JSON-LD da matéria em vídeo entregava o próprio .mp4 como imagem (e em
  caminho relativo): agora entrega a capa, com o domínio.

## 1.32.2 — 2026-10-07 · CPF da criança opcional

- Na matrícula de **menor de 18 anos**, o **CPF do aluno deixou de ser
  obrigatório** — no site e no **+ Novo aluno** do painel. Pedido da academia: nem
  toda criança tem CPF.
- O campo continua à vista, sem asterisco e com "(opcional para menor de idade)":
  quem tem o CPF da criança pode informar, e ele é conferido.
- O **CPF do responsável continua obrigatório** — é ele quem responde pela criança
  e paga. O CPF do aluno adulto também continua obrigatório.

## 1.32.1 — 2026-10-06 · E-mail opcional na matrícula

- O **e-mail deixou de ser obrigatório** na matrícula — no site e no **+ Novo aluno**
  do painel. Pedido da academia: muita gente não tem ou não lembra o e-mail, e o
  campo obrigatório travava a matrícula.
- Se for preenchido, continua conferido: um e-mail escrito errado ("fulano@") é
  recusado, com aviso.
- O resto da ficha completa (1.31.0) continua obrigatório.

## 1.32.0 — 2026-10-02 · Número da página nos impressos

- **Relatório que passa de uma folha sai numerado**: *"Página 1 de 3"*, *"Página 2
  de 3"*… no pé de cada folha. O que cabe numa folha só **não** ganha número —
  nada de "Página 1 de 1".
- Vale para todo impresso do sistema: relatórios, agenda, carnê — e a ficha e o
  contrato, se um dia passarem de uma folha.
- A decisão acompanha a orientação escolhida (vertical ou horizontal): a mesma
  lista deitada tem mais folhas, e a numeração acompanha.
- Com o número no rodapé, o navegador deixa de imprimir o dele (data e endereço da
  página), mesmo com "Cabeçalhos e rodapés" marcado.
- Nova suíte `testar-paginas-navegador.js`: imprime relatórios de verdade em PDF,
  conta as folhas e exige que a numeração apareça **exatamente** quando há 2 ou
  mais — inclusive no limite, aluno a aluno, até virar a segunda folha.

## 1.31.0 — 2026-10-01 · Aviso de matrícula nova na hora, e a ficha completa

**O painel avisa sozinho quando chega matrícula pelo site.** Antes a
pré-matrícula ficava esperando alguém lembrar de recarregar a página.

- **Um aviso aparece no canto da tela** — *"Nova matrícula pelo site — Fulano"* —
  com o botão **Revisar agora**. Ele **fica** até alguém fechar: a recepção pode
  estar atendendo no balcão na hora em que a matrícula chega.
- **A lista e o contador de Pré-matrículas se atualizam sozinhos.** As
  pré-matrículas agora aparecem **da mais nova para a mais velha** (antes, em
  ordem alfabética — a que acabou de chegar podia cair no meio), com o selo
  **nova** e a hora em que chegou ("chegou hoje às 14:32").
- **Com o painel em outra aba**, o título da aba mostra quantas chegaram, toca um
  aviso curto e — se a pessoa permitir, no botão **🔔 Avisar no computador** da
  tela de Alunos — o computador mostra a notificação.
- Se a internet cair ou o sistema for atualizado, o painel se reconecta sozinho e
  confere o que chegou no intervalo.
- Segurança: só quem está logado recebe os avisos, e a sessão é conferida a cada
  aviso — quem sai do sistema (ou é desativado) para de receber na hora.

**A ficha de matrícula ficou completa** — pedido da academia: dados básicos,
endereço e CPF obrigatórios, no site e no **+ Novo aluno** do painel.

- **CPF de todos, criança inclusive.** O CPF da criança não pode ser o mesmo do
  responsável.
- Obrigatórios para todos: nome, nascimento, sexo, CPF, nacionalidade, mãe, **pai**,
  WhatsApp, **e-mail** e o endereço inteiro (menos o complemento).
- Do aluno **adulto**: RG, órgão emissor, estado civil e profissão. Do
  **responsável** pela criança: nome, CPF, RG, órgão emissor, telefone, estado
  civil, profissão e nacionalidade.
- **O pai tem a saída "Não consta no registro"** — muitas famílias não têm o pai
  na certidão, e sem essa opção a pessoa inventaria um nome.
- **A edição de alunos antigos continua livre.** O histórico tem milhares de
  fichas sem esses dados; exigir tudo na edição impediria até trocar um telefone.

## 1.30.2 — 2026-09-30 · CPF "incorreto" na matrícula (e telefone colado errado)

Chegaram reclamações: *"coloco o CPF e diz que está incorreto"*, *"copio o CPF de
outro lugar, colo, e não vai"*. O servidor estava certo; o defeito era todo da
tela da matrícula, e só aparecia com teclado e colar de verdade. Reproduzido num
Chrome: **21 de 34 testes falhavam** no código que estava no ar.

- **Colar cortava o número.** O campo tinha limite de 14 caracteres, e o
  navegador corta o texto colado *antes* de o site vê-lo. CPF copiado com um
  espaço na frente, com "CPF:" na frente, ou do WhatsApp (que põe caracteres
  invisíveis em volta do texto) perdia o último dígito — e o CPF certo virava
  "inválido". Agora o site tira o que não é número e acha o CPF no texto colado.
- **Corrigir um dígito no meio jogava o cursor para o fim**, e o número digitado
  entrava no lugar errado. O cursor agora fica onde a pessoa pôs.
- **Apagar em cima do ponto ou do hífen não fazia nada** (a máscara recolocava).
  Agora apaga o dígito do lado.
- **Um CPF escondido travava o envio.** Quem digitava um CPF de adulto e depois
  corrigia a data de nascimento para a de uma criança ficava preso em "O CPF não
  confere" — apontando para um campo que tinha sumido da tela.
- **O aviso aparece embaixo do campo**, ao sair dele, e diz o que houve: *"O CPF
  tem 11 números — aqui há 10"* ou *"Este CPF não existe. Confira os números."*
- **CEP e telefone colados** também eram cortados: " 55038-270" perdia o último
  número, e **"+55 81 99999-0005" era gravado como "(55) 81999-9900"** — um
  WhatsApp errado. Agora +55 e o 0 da operadora são tirados.
- Nova suíte `testar-cpf-navegador.js` (34 provas): cola e digita no Chrome, com
  os eventos do próprio navegador, e envia a matrícula até o fim.

## 1.30.1 — 2026-09-29 · A foto do celular travava a matrícula

Chegou em vídeo: uma pessoa preenchia a ficha inteira, marcava os quatro
quadrinhos, apertava **Enviar matrícula** e recebia **"Falta preencher um campo
obrigatório."** — com tudo preenchido. Ninguém conseguia se matricular com uma
foto grande.

- **A causa (introduzida na 1.27.0):** um teto de 4 MB conferido no navegador
  **antes** de a foto ser reduzida. A foto do vídeo tinha 8,2 MB — tamanho comum
  de foto de celular — e o campo ficava inválido. Só que a foto é **reduzida no
  próprio aparelho** antes de subir (8 MB viram uns 200 KB): o tamanho original
  dela nunca importou.
- **Agora o teto de 4 MB vale só para o PDF**, que sobe como veio. Imagem pode ter
  até 30 MB — um limite largo, só para barrar o que claramente não é foto.
- **A mensagem diz o problema de verdade.** Campo preenchido mas recusado não é
  "falta preencher": o aviso aparece ao lado do arquivo, em vermelho, e repete no
  envio (ex.: *"O PDF tem 5.0 MB e o limite é 4 MB. Mande um print ou uma foto do
  comprovante"*).
- **Foto que o aparelho não consegue abrir** não aparece mais como "sem conexão
  com a academia" — a pessoa ficava tentando de novo à toa.
- Nova suíte `testar-matricula-navegador.js`: abre a matrícula num Chrome de
  verdade, põe uma foto de mais de 8 MB, preenche e envia. Rodada contra o código
  que estava no ar, ela reproduz o vídeo exatamente.

---

## 1.30.0 — 2026-09-28 · Data e vencimento automáticos, e a ficha com as autorizações

### A matrícula online já chega com a data

A pré-matrícula enviada pelo site passa a chegar **com a data do envio** na
"Data da matrícula". Antes o campo ficava em branco até alguém efetivar — quem
se matriculava no sábado aparecia com a data que a secretaria digitasse na
segunda.

- A data é a do **fuso da academia**: um envio às 22h30 de sábado em Caruaru
  já é domingo no relógio do servidor, e a data certa é a de sábado.
- **As pré-matrículas que já estavam esperando** também ganham a data: ela sai
  do momento do envio, que sempre ficou gravado. Acontece sozinho, na primeira
  subida do sistema depois da entrega.

### O dia do vencimento sai da regra da academia

| Matrícula nos dias | Vence todo dia |
|---|---|
| 01 a 07 | 05 |
| 08 a 12 | 10 |
| 13 a 17 | 15 |
| 18 a 22 | 20 |
| 23 a 27 | 25 |
| 28 a 31 | 28 |

- **O dia 28 não estava na tabela que a academia mandou** (ela ia de "23 a 27"
  para "29 a 31"). Ficou no grupo do 28, que é o que a própria tabela sugere —
  e é uma linha só para trocar, se a direção decidir outra coisa.
- O dia vem **preenchido** na matrícula online, no cadastro pelo painel e na
  efetivação. No painel, trocar a data da matrícula muda o dia junto — **a não
  ser que alguém tenha digitado outro dia**, que é combinado com o aluno e fica.
- A cobrança também passou a seguir a regra para quem não tem dia no cadastro
  (antes, era o próprio dia da matrícula). **Nenhum boleto mudou**: a cobrança
  do Sicredi ainda não foi ligada, e nenhum carnê tinha sido emitido.

### A ficha impressa mostra as autorizações marcadas no site

Na ficha de quem se matriculou pelo site aparece o bloco **"Autorizações
marcadas na matrícula online"**, com os quatro quadrinhos marcados, as palavras
exatas e quem marcou e quando ("Marcadas pelo responsável legal em 27/09/2026
14:32, no envio pelo site").

- **As palavras são as do dia do envio**: ficam gravadas junto da matrícula,
  para a ficha não imprimir um texto que a pessoa não viu, se um dia o
  formulário mudar.
- **Na matrícula feita no balcão o bloco não aparece**, de propósito: o primeiro
  texto diz "realizei a matrícula online", e imprimi-lo numa ficha de balcão,
  mesmo em branco, seria uma declaração falsa no papel que a pessoa assina.
- **A letra da tabela ficou menor**, para caber tudo sem o ajuste automático
  encolher também as condições da matrícula. Conferido imprimindo: **uma folha**
  em retrato (sem precisar encolher nada) e em paisagem.
- O topo da ficha ganhou o **dia do vencimento** ("todo dia 05").

---

## 1.29.0 — 2026-09-25 · "Faça sua matrícula" e os dados do Pix na ficha

### A chamada virou "Faça sua matrícula — clique aqui"

Os 18 botões que diziam "Garanta sua vaga" — no menu de todas as páginas, no
topo da home e no fim de cada matéria — agora dizem **"Faça sua matrícula —
clique aqui"**, pedido da academia.

- **Onde não há o que clicar, fica só "Faça sua matrícula".** O título da aba e
  do compartilhamento da página de matrícula, o título grande dela e o índice
  da busca interna: "clique aqui" num resultado do Google parece erro, e no
  título da própria página não leva a lugar nenhum.
- **O botão do menu encurta numa faixa só.** Com o texto inteiro ele tem 304px;
  entre 981px e 1180px de tela — notebook comum — não cabia na linha dos outros
  seis itens, quebrava em duas e empurrava o menu inteiro para baixo (medido na
  tela, em 1024px). Nessa faixa aparece "Faça sua matrícula"; no celular (menu
  em gaveta) e na tela larga, o texto inteiro.
- O link de cada cartão de modalidade ("Garantir vaga →") não mudou: é outro
  texto, num espaço pequeno. Se quiser, troca-se também.

### Os dados do Pix, embaixo do comprovante

Na ficha de matrícula, logo abaixo do campo do comprovante, um cartão com a
**chave Pix (CNPJ 02.192.745/0001-25)**, o **banco (Nubank)** e os **nomes que
aparecem no Pix: Ronaldo José de Menezes ou BemEstarClinic&FormsFitness**.

- **A chave foi conferida** antes de ir ao ar: os dígitos verificadores do CNPJ
  batem. Chave com um dígito trocado é dinheiro que não chega — ou que chega a
  outra pessoa —, e o site não teria como perceber. Uma prova refaz essa conta
  a cada rodada, para o dia em que alguém trocar a chave.
- **"Nome que aparece no Pix" existe para tranquilizar.** Quem paga vê no
  aplicativo o nome de uma pessoa, e não o da academia; sem aviso, isso parece
  golpe. O cartão diz que os dois nomes são da academia.
- **Botão "Copiar chave"**, que copia só os números — o formato que todo
  aplicativo de banco aceita. Digitar 14 números é onde se erra. Se o
  navegador não deixar copiar, a chave fica **selecionada** para a pessoa
  copiar pelo menu, em vez de falhar em silêncio.
- No celular, rótulo em cima e valor embaixo, e o botão com 44px de altura — o
  tamanho de um toque de dedo.

---

## 1.28.0 — 2026-09-23 · CEP na matrícula, blog que abre fechado e a ficha sem buraco

### O CEP preenche o endereço, também no site

O que o painel ganhou na 1.26.0 chegou a quem se matricula pelo site: digitou o
CEP, vêm rua, bairro, cidade e estado, e o cursor salta para o número.

- **O CEP passou a ser o PRIMEIRO campo do endereço.** No fim da linha, como
  estava, a pessoa já teria digitado à mão tudo o que ele traria.
- **Quem pergunta é o nosso servidor** (`/api/publico/cep`), não o navegador: a
  página não fala com serviço de terceiro, e ninguém de fora fica sabendo que
  alguém está preenchendo uma matrícula aqui. Mesmo ViaCEP → BrasilAPI de
  reserva e o mesmo cache de um dia que o painel usa.
- Como esta porta é aberta (o formulário é aberto), ela tem **freio de 20
  consultas por hora por endereço** — folgado para gente, inútil para quem
  quisesse usar o site como repasse gratuito de consulta de CEP.
- **CEP de cidade inteira** (sem rua) preenche só cidade e estado, avisa, e
  limpa a rua que o CEP ANTERIOR tinha preenchido — deixá-la seria um endereço
  errado com cara de certo. O que a pessoa digitou nunca é apagado.

### No painel, cada matéria do blog abre fechada

A tela do Blog mostrava todas as matérias abertas ao mesmo tempo, cada uma com
título, URL, data, resumo, capa e o conteúdo inteiro num editor. Com nove
matérias, achar a certa era rolar metros. Agora cada uma é uma **dobra**: a
lista cabe na tela, o clique abre a que interessa.

- A faixa fechada mostra **título, data e o selo "rascunho"** quando a matéria
  ainda não tem URL publicada.
- **Todas começam fechadas.** A que você abriu continua aberta depois de salvar
  — fechá-la na cara de quem está trabalhando seria trocar um incômodo por outro.
- **Matéria nova nasce aberta**: clicar em "+ Nova matéria" e não ver nada
  acontecer pareceria um botão quebrado.

### A ficha do aluno parou de abrir um buraco no meio

Com a foto e o comprovante empilhados, a coluna da direita ficava com o dobro
da altura do formulário ao lado. Agora os dois ficam **lado a lado**, do mesmo
tamanho, com os botões em linha embaixo de cada um. O retrato preenche o quadro;
o comprovante aparece **inteiro** — cortar um recibo esconde justamente o valor
e a data, que é o que a secretaria abre a ficha para ver.

### A entrega parou de poder corromper o banco

A entrega da 1.27 falhou no servidor e, ao "restaurar por segurança", **corrompeu
o banco de produção**. Três defeitos, em sequência — os três consertados aqui.

- **O guarda dava alarme falso.** Ele compara o inventário antes e depois e viu
  "36 textos" virarem 39: os três a mais eram os campos novos da seção Contato,
  que o próprio sistema semeia ao subir. Toda versão que acrescenta campo
  dispararia o alarme. Agora ele **só restaura quando alguma contagem CAI** —
  perder conteúdo é o número cair; subir é conteúdo novo, e é apenas informado.
- **A restauração trocava o banco com o site no ar.** O SQLite roda em WAL: o
  `site.db` era substituído e o `site.db-wal` continuava o do arquivo anterior.
  Os dois descasavam e o banco passava a responder *"database disk image is
  malformed"* — as páginas estáticas no ar, e nada que lesse o banco
  funcionando. Agora a restauração **para o serviço antes** de tocar no arquivo
  e leva o `-wal` e o `-shm` junto, guardados.
- **A republicação morria com `EACCES`.** O deploy roda como `deploy` e o
  serviço como root: as páginas geradas pertencem a root. Agora o deploy só
  **deixa um pedido** em `data/.republicar` e **quem republica é o serviço ao
  subir** — com a identidade que sempre escreveu esses arquivos, sem alargar o
  sudo do `deploy` (neste servidor mora o banco com prontuário de paciente).

### O convite no fim das matérias

De "Curtiu? Venha viver isso na prática: agende uma aula experimental na Forms
Fitness 🏊" para **"Curtiu? Venha viver isso na prática na Forms Fitness."** — o
texto prometia aula experimental e o botão logo abaixo dizia "Garanta sua vaga";
eram duas promessas diferentes no mesmo cartão.

---

## 1.27.0 — 2026-09-22 · A matrícula chega completa, e a seção Contato virou campo

### Foto e comprovante vêm junto com a matrícula

Quem se matricula pelo site agora **envia a foto do aluno e o comprovante de
pagamento na própria ficha**, e os dois são obrigatórios: sem eles o formulário
não envia.

- **Por que mudou.** Os dois documentos iam pelo WhatsApp, depois. O que chega
  pela conversa se perde no meio do dia — e a secretaria terminava correndo
  atrás da foto e do comprovante de gente que já tinha preenchido a ficha
  inteira. Chegando junto, a matrícula chega completa ou não chega.
- **O que a pessoa vê.** Dois campos no fim do formulário, o nome do arquivo
  escolhido logo abaixo (no celular o seletor some sem dizer o que ficou
  selecionado) e o aviso de tamanho antes de gastar o envio. O comprovante
  aceita **PDF**, porque é o que o aplicativo do banco gera — obrigar a
  fotografar a tela do PDF faria gente desistir no último campo.
- **A foto é reduzida no próprio aparelho** antes de subir, a 1024 px. Além de
  não subir 4 MB para ocupar 3×4 cm na ficha, redesenhar a imagem descarta os
  metadados EXIF — que numa foto de celular incluem a **localização GPS** de
  onde ela foi tirada, muitas vezes a casa da criança.
- **O comprovante sobe como veio.** Reduzir um print apagaria justamente o que
  a secretaria precisa ler: o valor e a data em letra pequena.
- **O que decide o tipo do arquivo são os bytes**, não o nome nem o que o
  navegador afirmou: JPG/PNG/WEBP pela assinatura da imagem, PDF por "%PDF-".
- **Onde os arquivos ficam.** No banco de dados da academia, como a foto que o
  painel já guardava — nunca numa pasta do site. Só abre quem entra no painel
  com senha, e o PDF desce como anexo, e não dentro de uma aba do painel.
- **Some junto com a pré-matrícula.** Apagar uma pré-matrícula apaga também a
  foto e o comprovante dela: a política de privacidade promete que o que não se
  confirma é apagado.
- **No painel**, o comprovante aparece ao lado da foto no cadastro do aluno, e a
  secretaria pode **abrir, trocar ou remover** — trocar serve para o print
  errado, remover serve para depois de conferido.

### A seção "Contato" do site virou campo do painel

O rótulo, o título e a descrição da seção de contato eram texto fixo no site.
Eram os únicos cabeçalhos que sobraram de fora quando as outras seções viraram
campos — e logo os que mais mudam com a campanha do mês ("aula experimental",
"matrícula aberta", "turma de férias"). Ficam em **Textos do site**, junto dos
cabeçalhos das outras seções; a aba **Contato** continua com os dados
(telefone, e-mail, endereço) e agora diz onde o texto está.

---

## 1.26.0 — 2026-09-16 · CEP que preenche o endereço e carnê de boletos do Sicredi

### CEP preenche o endereço

No cadastro do aluno, digitar o CEP preenche **rua, bairro, cidade e UF**, e o
cursor salta para o número. O CEP passou para o **começo** da seção de
endereço. No fim da linha, como estava, a secretaria já teria digitado à mão
tudo o que ele preencheria.

- **Quem consulta é o servidor, e não o navegador.** O painel roda com
  `connect-src 'self'`, e abrir uma exceção para um site de CEP afrouxaria a
  trava da tela que guarda CPF e foto de criança.
- **Há um serviço de reserva.** Consulta o ViaCEP; se ele cair ou não conhecer
  o CEP, consulta a BrasilAPI. Só quando os dois falham a tela diz para digitar
  à mão.
- **Só preenche o que veio.** CEP de cidade inteira (ex.: 55120-000, Riacho das
  Almas) não tem rua: a tela avisa e põe o cursor na rua. O que a secretaria
  digitou fica. Mas a rua e o bairro que o **CEP anterior** preencheu são
  limpos: a primeira versão os deixava, e a "Avenida Caruaru" de um CEP ficava
  num endereço de Riacho das Almas, errado com cara de certo (achado conferindo
  na tela). Número e complemento nunca são tocados.
- **Trocar o CEP no meio da busca descarta a resposta antiga.** Preencher o
  endereço do CEP anterior seria o pior erro, porque parece certo.
- A consulta **exige login**; aberta, viraria um repasse gratuito para quem
  quisesse usar o servidor da academia.

### Carnê de boletos (Sicredi, com QR Code Pix)

Na tela do aluno, o botão **Boletos** mostra, antes de gerar, o que vai ser
cobrado: cada mês até dezembro, com vencimento e valor, e quem é o pagador. Os
boletos são **registrados no Sicredi** pela API de Cobrança como **boleto
híbrido**: pagáveis pelo código de barras em qualquer banco ou pelo Pix. O
carnê sai em A4, três parcelas por folha, cada uma com o recibo do pagador e a
ficha de compensação.

**Decisões da academia (16/09/2026):**

| | |
|---|---|
| Vencimento | **dia de cada aluno** (campo novo *Vencimento (dia)*; em branco, o dia da matrícula) |
| Multa e juros | **2%** de multa e **1% ao mês** de juros (enviados como valor por dia) |
| Negativação / protesto | **não automáticos**; a academia decide caso a caso |
| Pagador | o aluno; se menor de idade, o **responsável** (como no contrato) |

**Nenhum mês é cobrado duas vezes.** Três travas, uma para cada caminho até a
cobrança dobrada:

1. **No banco de dados.** Um índice único permite um só boleto vivo por aluno
   por mês. Dois cliques, duas abas ou duas secretarias esbarram nele.
2. **O "nosso número" é gerado aqui**, com o dígito verificador do manual do
   Sicredi, e gravado **antes** de ir ao banco. Se a rede cai depois de o
   pedido chegar e antes de a resposta voltar, a parcela fica como
   *sem resposta*. A tentativa seguinte **consulta** o banco por aquele número
   antes de registrar de novo.
3. **Só é adotado o boleto que é nosso.** Achando o número já usado, o boleto
   só é aceito se o "seu número" e o valor forem os deste aluno. Um boleto
   emitido por outro caminho (Internet Banking) com o mesmo número não é
   confundido: o número é trocado e o registro segue.

**O que vai ao papel é conferido.** Antes de imprimir, o código de barras
passa por três conferências: o dígito verificador, a linha digitável igual à
do código de barras e o valor igual ao do registro. Em produção, boleto que
não passa **fica fora do carnê**. O código de barras é desenhado em milímetros
no padrão FEBRABAN (barra fina de 0,254 mm, 102,9 mm de largura, 13 mm de
altura), para o leitor do caixa ler.

**Mais:**
- *2ª via* por parcela: o PDF oficial gerado pelo Sicredi.
- *Conferir pagamentos* consulta o banco e marca o boleto como pago, com valor
  e data.
- *Cancelar* pede a baixa ao banco. Boleto pago não se cancela, e o mês
  cancelado pode ser gerado de novo.
- Boleto emitido **não se apaga** do banco de dados, nem por comando manual
  (gatilho). Gerar, cancelar e imprimir ficam na auditoria.
- Sem credenciais, a tela diz o que falta e não oferece botão que não
  funciona. Em `SICREDI_AMBIENTE=sandbox`, os carnês saem com a tarja
  "Teste — não pague".

**As credenciais ficam num `.env` no servidor, fora do git.** O `.env` é
novidade neste projeto (o servidor passou a lê-lo na subida), e o
`.gitignore` **não o protegia**. Num repositório público, um `.env`
commitado publicaria a chave de emitir boleto em nome da academia. Agora está
protegido, e há um `.env.exemplo` com o passo a passo para obter a chave.
DEPLOY.md, seção 8b.

**Dependência nova:** `qrcode` (a mesma do Alafcell). Ela é carregada só quando
o carnê é desenhado: se o `npm install` da entrega falhar (o `deploy.sh` segue
mesmo assim), o site continua no ar e o carnê sai sem o QR, com o código de
barras valendo.

### Defeito antigo corrigido

**O git tratava o `gestao/rotas.js` como binário.** A linha que limpa
caracteres de controle tinha os próprios caracteres **crus** dentro da
expressão regular, e não escritos como `\x00`. Funcionava, mas todo diff desse
arquivo aparecia como `Bin`, sem mostrar a mudança. Agora estão escritos como
escape.

### Provas

**232 na suíte da gestão** (eram 178), e nenhuma sai na internet: a suíte sobe
um ViaCEP/BrasilAPI falso e um **Sicredi falso**. O Sicredi falso confere
chave, contexto, token, cooperativa e posto, e simula a resposta perdida, o
nosso número ocupado, a recusa e o token vencido. A matemática é provada contra
os **exemplos do manual do Sicredi**: o nosso número `182000011` e a linha
digitável do exemplo de cadastro.

**21 sabotagens.** Duas precisaram de conserto na prova, e não no código:
- **O exemplo do manual é cego para peso errado no dígito do nosso número.**
  Com pesos de 2 a 8 (em vez de 2 a 9) ele dá o mesmo dígito, por
  coincidência. Entrou um vetor calculado à mão (`262000010`), que muda com o
  erro.
- **Tirar a leitura do `.env` derrubava a suíte inteira**, em vez de reprovar
  uma prova. Suíte que quebra não é suíte que viu o defeito. As provas dos
  boletos passaram a falhar limpas quando o servidor não responde o esperado.

A suíte do site (272) passou numa **cópia** do projeto. Ela publica o site, e
no projeto de verdade teria reescrito as páginas geradas que estão no git.

---

## 1.25.1 — 2026-09-14 · assinaturas da contratada sem fundo preto, ao lado do aluno

**O fundo preto.** A imagem das assinaturas saía no contrato dentro de um
retângulo preto. O envio passava a imagem pelo mesmo redutor das fotos, que
grava sempre em JPEG — e JPEG não tem transparência: o fundo transparente do
PNG virava preto. Agora o envio das assinaturas grava em **PNG** e respeita a
transparência. Se vier um escaneamento com papel branco (JPG ou PNG sem
transparência), o painel **tira o papel** antes de salvar: o branco vira
transparente e a tinta fica na mesma cor.

**Mais natural.** A imagem limpa foi refeita a partir do escaneamento
original, com uma tinta só (grafite azulado) e o traço claro da caneta com
mais corpo. A primeira tentativa, que separava a caneta azul do texto
impresso, ficou manchada: o scanner registrou o mesmo traço metade azul,
metade cinza. Também saíram os pontinhos de pó do scanner.

**Posição.** As assinaturas da contratada deixaram de ocupar uma faixa na
largura toda embaixo do texto. Ficam **ao lado da assinatura do aluno**,
logo abaixo de "Caruaru (PE), data". A linha do aluno desce até a altura dos
traços da imagem, e as quatro assinaturas ficam numa fileira só. A imagem tem
altura fixa (35 mm), para o ajuste de uma folha medir o contrato sem esperar
o arquivo carregar. Sem imagem cadastrada, continua como na 1.25.0: local e
data ao lado do aluno e três linhas em branco embaixo.

**Para quem já enviou a imagem:** apague a de fundo preto e envie de novo em
Contrato ▸ Assinaturas da contratada. Contrato já gerado guarda a imagem que
tinha. Se algum saiu com o fundo preto, gere de novo.

---

## 1.25.0 — 2026-09-14 · rodapé do contrato e as assinaturas da contratada

**Rodapé do contrato.** No lugar do endereço que o Word trazia no fim, o
contrato gerado sai
com **site, e-mail administrativo, Instagram e WhatsApp**. Site, Instagram e
WhatsApp vêm de Gestão do site ▸ Contato; o **e-mail administrativo** é um
campo novo em Configurações ▸ Rodapé do contrato (vazio, usa o de contato do
site). O rodapé faz parte do contrato congelado: vale para os gerados daqui em
diante, e os antigos não mudam.

**Assinaturas da contratada.** A imagem com as assinaturas do contratado
(Ronaldo José de Menezes) e das duas testemunhas foi recortada do Word e
limpa (fundo do papel transparente). Enviada em Contrato ▸ Assinaturas da
contratada, ela sai impressa em todo contrato gerado depois; só a linha do
aluno (ou do responsável) fica em aberto. **A imagem não vai para o git** — o
repositório é público —, e por isso é enviada pelo painel.

**Dados pessoais fora do repositório.** A primeira transcrição do contrato
(1.20.0) levou para o código o RG, o CPF e o endereço de correspondência do
diretor — e o repositório é público no GitHub. O modelo semente agora traz só
o nome e o cargo; a qualificação completa fica no banco (tela Contrato), que
não vai para o git. Prova nova na suíte: o modelo semente não tem CPF nem RG.
O exemplo do campo CREF deixou de usar o número real.

## 1.24.2 — 2026-09-14 · o código de matrícula começa em 004149

Os cadastros antigos da academia vão até 4148, então a numeração do sistema
começa em **004149** (era 004148). A regra de sempre continua: o próximo
código é o maior entre 4148 e o maior já cadastrado, mais um — um aluno
antigo digitado com o código dele não puxa a sequência para trás, e um código
já em uso é recusado.

## 1.24.1 — 2026-09-14 · a entrega que parou no --publicar

A entrega automática da 1.20→1.24 terminou com erro em dois pontos. O site
ficou no ar e nenhum dado se perdeu, mas as páginas não foram refeitas.
- **O `--publicar` falhou** porque desde a 1.20 carregar o `server.js`
  instalava as tabelas da gestão logo no começo — e instalar é escrever no
  banco. A entrega roda os comandos de linha como o usuário `deploy`, que no
  servidor só LÊ o banco do serviço (que roda como root). Até a 1.19 o
  `--publicar` só lia; na 1.20 passou a tentar escrever e morreu. Agora a
  instalação da gestão fica DEPOIS dos comandos de linha: quem instala é o
  serviço, ao subir. Há prova: comando de linha com banco somente-leitura e
  sem a gestão passa, e não cria tabela nenhuma.
- **"O CONTEÚDO MUDOU. Restaurando por segurança." foi alarme falso.** O
  inventário do deploy contava todas as linhas de configuração como "textos",
  e a gestão grava 8 configurações próprias ao subir (36 → 44). Agora "textos"
  conta só as do site, e o inventário passou a contar também **alunos e
  contratos** — são dados da academia que um deploy não pode sumir.
- O erro do `--publicar` agora aparece na saída da entrega, em vez de ir para
  o /dev/null.

## 1.24.0 — 2026-09-14 · tabelas maiores e paginação em todas

**Tabelas maiores na tela.** O conteúdo do painel parava em 1000px de
largura: numa tela grande as tabelas ficavam espremidas no meio, com faixa
vazia dos lados. Agora usa a largura da tela (até 1640px), com letra e
espaçamento de lista — lê-se de relance.

**Paginação em todas as tabelas.** Embaixo de cada uma: "Mostrando 1–20 de
57", os botões de página (1 … 4 5 6 … 12, nunca uma fileira de 40) e quantos
por página (10, 20, 50 ou 100 — a escolha fica lembrada por tabela).
- **Alunos e Auditoria são paginados no SERVIDOR**: são as que crescem sem
  limite. A lista de alunos antiga cortava em 500 sem avisar — com o código
  começando em 4148, a academia tem milhares de alunos no histórico.
- As demais (turmas, atividades, professores, calendário, usuários, versões e
  histórico de contratos, indicadores, Acessos) são paginadas na tela, por
  uma função só que se aplica **sozinha** a toda tabela que aparece — tabela
  criada no futuro já nasce paginada.
- Fica de fora a grade de atividades do aluno: ela é formulário, e esconder
  uma linha numa página 2 esconderia uma atividade que vai ser salva.
- Trocar filtro ou busca volta para a página 1. A Auditoria perdeu o
  "Carregar mais" — agora é página como as outras.

## 1.23.0 — 2026-09-14 · cadastro de professores

O professor deixou de ser um texto digitado em cada turma ("Ronaldo",
"ronaldo" e "Prof. Ronaldo" eram três pessoas) e virou um **cadastro**:
menu **Professores**, com nome, CREF, telefone, e-mail, observação e ativo.
- **Turma**: o campo Professor é um **select** dos professores cadastrados.
- **Atividades do aluno**: a coluna Professor também virou select. A primeira
  opção é "o da turma (Ronaldo)"; escolher outro vale só para aquele aluno
  naquela atividade. A ficha impressa mostra o professor de cada atividade.
- O nome sai **sempre do cadastro**: renomear um professor muda o nome em
  todas as turmas, fichas, relatórios e indicadores, sem cópia desatualizada.
- Nome repetido é recusado (sem diferença de maiúsculas). Professor com turma
  ou aluno não se apaga — inativa: some das listas de escolha e continua onde
  já estava.
- **Migração automática**: o nome que estava digitado em cada turma virou um
  professor cadastrado, um por pessoa ("Ronaldo" e "ronaldo" viram um só).

## 1.22.1 — 2026-09-13 · a tela confere se as atividades foram gravadas

"Criando a atividade mas não está salvando." O servidor que atendia ainda
era o de ANTES da 1.22.0 (iniciado antes da atualização): a tela, lida do
disco a cada acesso, já mandava a lista de atividades, e o servidor antigo a
descartava em silêncio — respondia "ok", a janela fechava, nada gravado.
- O servidor agora responde **quantas atividades o aluno ficou tendo**, e a
  tela confere com quantas mandou. Se não bater, ela diz: "As atividades NÃO
  foram gravadas — reinicie o servidor e salve de novo", e a janela não fecha.
- A confirmação "Cadastro salvo" sumia quando havia aviso de vaga — e também
  quando a mensagem anterior tinha sido um erro, porque a tela conferia uma
  marca que ficava presa na caixa de mensagens. Agora a confirmação sai
  sempre, com o aviso de vaga junto quando houver.

## 1.22.0 — 2026-09-13 · várias atividades por aluno, indicadores e agenda para compartilhar

**Atividades do aluno, como no sistema antigo.** No cadastro, abaixo de
Observação, a área **Atividades** é uma grade: atividade, os **dias marcados**
(Seg a Sáb), o horário, o professor e a mensalidade de cada uma. Um aluno pode
fazer natação às 06h (terça e sexta) e hidroginástica às 07h (terça, quarta e
sexta). "+ Adicionar atividade" põe mais uma linha; o × tira.
- Nova tabela `g_matriculas` (aluno × turma, com os dias e a mensalidade). A
  mensalidade do aluno virou o **total** das atividades — é o valor do contrato.
- **Migração automática**: a turma única que cada aluno tinha virou a primeira
  matrícula dele, com a mesma mensalidade e os dias da academia. Roda uma vez só.
- Editar grava **por diferença**: a data em que o aluno entrou numa turma
  sobrevive a uma edição qualquer.
- **Contrato**: "atividade física de Natação e Hidroginástica … das 06:00h e
  das 07:00h" sai do modelo que já existe. Dois marcadores novos para quem
  quiser detalhar: `{{ATIVIDADES_HORARIOS}}` (cada atividade com o seu horário
  e os seus dias) e `{{DIAS_ALUNO}}` (os dias deste aluno — o `{{DIAS_AULA}}`
  continua sendo o da academia).
- **Ficha**: a grade de atividades com os dias marcados, o horário, o professor
  e a mensalidade, logo abaixo dos dados principais.
- Relatórios (alunos, aniversariantes) mostram as atividades de cada um.

**Vagas: permitido passar, com aviso.** A turma pode receber aluno além do
limite. Na grade do cadastro aparece "12 de 12 vagas · passará do limite"; ao
salvar, o sistema avisa "a turma passou do limite: 13 alunos para 12 vagas";
em Turmas, Indicadores e no relatório de turmas ela fica marcada como
**excedente +1**. Pré-matrícula não ocupa vaga — só conta quando é efetivada.

**Indicadores** (menu Gestão da academia). Alunos ativos, pré-matrículas,
inativos, turmas acima do limite, e dois gráficos: **alunos por turma** (com o
traço do limite de vagas e o excedente em vermelho, sempre com o texto
"excedente" — a cor nunca carrega o aviso sozinha) e **alunos por atividade**
(quem faz duas turmas da mesma atividade conta uma vez). Passar o mouse mostra
o detalhe; os números também estão em tabela.

**Agenda para compartilhar.** Na Agenda, "Imagem e impressão do mês":
- **Imagem para rede social**, desenhada no próprio navegador: feed
  (1080×1350) ou stories (1080×1920), com o mês em tons pastel, a legenda, as
  datas do mês e o contato público da academia no rodapé. Botão "Baixar imagem".
- **Impressão para os alunos**, em A4, vertical ou horizontal.
- As duas mostram só o que vale: a data que perdeu para outra no mesmo dia não
  aparece.

**Impressão sem cabeçalho e rodapé do navegador, vertical ou horizontal.** A
data, o título, o endereço da página e o "1/1" que o navegador punha no papel
sumiram: a página não tem mais margem para ele usar — a margem vem da própria
folha, repetida em cada página impressa. Ficha, contrato, relatórios e agenda
ganharam os botões **Vertical / Horizontal**; a escolha fica lembrada, e o
ajuste de uma folha da ficha e do contrato refaz a conta para a orientação.
- As caixas da ficha passaram a ter altura proporcional à letra: antes, na
  horizontal, elas não encolhiam com o ajuste e a ficha não cabia nem com a
  letra no mínimo.
- O "Página 1" fixo do cabeçalho saiu (mentia nos relatórios de várias folhas).

## 1.21.0 — 2026-09-11 · calendário com cor, auditoria e sobre o sistema

**Calendário com três tipos de dia.** O cadastro de feriados virou o
**calendário** da academia: cada data diz o que o dia é — **feriado**
(vermelho, sem aula), **dia de aula** (azul, para uma reposição fora da regra
da semana) ou **outra atividade** (amarelo: exame de pele, capacitação da
equipe de natação). Na Agenda, **clicar num dia** abre o cadastro já com a
data.
- **Data de um dia só vale mais que a que se repete.** É assim que a academia
  diz "este ano, no São João, tem aula": cadastra 24/06/2026 como dia de aula,
  e o feriado anual continua valendo em 2027. O feriado que perdeu aparece
  riscado na lista do mês, com o motivo.
- No mesmo nível, feriado vence atividade, que vence dia de aula. Atividade
  num dia de aula mantém a aula; atividade num feriado, não.
- As datas que já existiam continuam feriado; tipo de dia desconhecido é
  recusado, em vez de virar feriado em silêncio.
- A coluna "Em 2026" achava a data pelo NOME: duas datas chamadas "Exame de
  pele" mostravam o mesmo dia. Agora é pelo registro.

**Horário da matrícula só por lista.** No formulário do site, o horário é
sempre um select com as turmas cadastradas — o campo de texto livre saiu. Sem
turma aberta, o envio fica travado com um aviso para falar pelo WhatsApp (e o
servidor também recusa). No **Revisar pré-matrícula**, o "Pediu no site" em
texto virou o próprio select de horário, já com o que a pessoa escolheu; o
texto livre das pré-matrículas antigas aparece como nota embaixo.

**Máscara de real** nos campos de dinheiro (mensalidade do aluno e mensalidade
padrão da atividade): digitar 1-1-0-0-0 dá **R$ 110,00**.

**Auditoria do sistema** (menu da conta, só administrador). Cada alteração
feita no sistema — cadastros, contratos, modelo, configurações, calendário,
usuários e também o site (textos, blog, fotos, publicar) — fica registrada com
quem, quando, sobre o quê, o resultado (feito, recusado, erro) e o endereço de
onde veio. Entram também as entradas no sistema, as tentativas de senha
recusadas e as **impressões** de ficha, contrato e relatório.
- **Ninguém apaga nem edita a auditoria**, nem o administrador: o banco recusa
  (gatilhos, como nos contratos).
- O registro nasce num gancho que olha **toda** requisição que muda algo —
  rota nova entra sozinha, sem ninguém lembrar.
- **Pré-matrícula entra só pelo número, nunca pelo nome** — nem a recebida
  pelo site, nem as ações da equipe sobre ela (editar, imprimir, apagar). A
  política promete apagar a pré-matrícula que não se confirma, e a auditoria
  não se apaga: com o nome da criança nela, a promessa viraria mentira. Depois
  de efetivada (aí há contrato), o registro cita nome e código. A entrada do
  site também vai **sem o IP**. A política de privacidade ganhou um parágrafo
  sobre a auditoria.
- Leitura comum (abrir telas e listas) não entra: esconderia o que importa.
- Filtros por pessoa, período e texto; lista em páginas.

**Sobre o sistema** (menu da conta, todos). Versão atual, desde quando o
servidor está no ar, plataforma, e o **histórico de versões** lido deste
arquivo — um lugar só para escrever o que mudou.

### Correções que vieram junto

- **Arquivos internos saíam pela web.** A proteção era uma lista do que é
  PROIBIDO, e deixava passar qualquer `.js` da raiz que não fosse `server.js`
  ou `db.js`: `testar.js`, `testar-gestao.js` (com a senha inicial dentro),
  `backup.js`, `limitador.js` — além das pastas `docs/` (a documentação
  técnica) e `ci/`. Agora vale a lista do que é **permitido**: páginas
  geradas, `assets/`, `admin/` e cinco arquivos da raiz.

## 1.20.0 — 2026-09-11 · a gestão da academia

O painel deixou de só editar o site. O menu lateral agora tem dois grupos —
**Gestão da academia** (aberto) e **Gestão do site** (tudo o que já existia,
sem mudar nada) — e uma barra no topo com atalhos e o menu da conta, na
arquitetura da área restrita do BemEstar.

**Alunos.** Cadastro completo, na ordem da ficha de papel: dados, endereço em
partes (o contrato precisa de cada pedaço), documentos, responsável quando o
aluno é menor, turma, mensalidade e foto. Status **ativo / inativo /
pré-matrícula**, estado civil com todas as opções (incluindo Separado(a)).
- **Código de matrícula continua do 004148**, para bater com os cadastros de
  papel. Pode ser digitado à mão; o próximo é sempre o maior + 1.
- **Pré-matrícula não gasta código.** Só a efetivação pela secretaria numera —
  um formulário aberto na internet não pode consumir a sequência.
- **Foto** reduzida no navegador (o que também tira a localização GPS do
  arquivo), guardada no banco e servida só com login.

**Ficha e contrato em uma folha cada.** A ficha segue o modelo impresso, com
as **condições da matrícula** no pé — texto editável em Configurações, que não
aparece no site. O **contrato é o documento Word transcrito**, alimentado pelo
cadastro; para aluno menor, o contratante é o responsável. Um script encolhe a
letra até caber em uma folha, com piso, e avisa se nem assim couber.

**Histórico de contratos imutável.** Cada contrato gerado guarda o texto
exatamente como saiu, com data, hora, quem gerou e se foi assinado. **O banco
recusa alterar ou apagar** (gatilhos no SQLite), não só a tela. O **modelo** é
editável, com marcadores, pré-visualização e versões; vale dali em diante.
A imagem das assinaturas da contratada é enviada no painel e não vai para o
repositório.

**Atividades, Turmas, Agenda, Relatórios, Configurações.** Turma por horário,
com a opção de aparecer no site. Agenda do mês em tons pastel: azul nos dias de
aula, vermelho nos feriados. Dias de aula por checkbox (terça, quarta e sexta
de fábrica). **15 feriados semeados** — nacionais, de Pernambuco e de Caruaru,
com a Sexta-feira Santa calculada pela Páscoa; incluir, editar e remover à
vontade. Carnaval e Corpus Christi ficaram de fora: são ponto facultativo.
Relatórios: ficha do aluno, aniversariantes, alunos ativos, inativos, turmas
ativas e inativas.

**Usuários.** O login pede usuário e senha. O primeiro, `admin`, herda a senha
que já existia — ninguém fica trancado do lado de fora na atualização. Perfis
administrador e secretaria; desativar ou trocar a senha de alguém derruba as
sessões dele; o último administrador não pode ser desativado. "Usuário
inexistente" e "senha errada" recebem a mesma resposta.

**A matrícula do site grava na gestão, em vez de ir pelo WhatsApp.** O
formulário foi revisto contra a ficha de papel e ganhou o que faltava: turma
(lida da gestão na hora), sexo, nacionalidade, órgão emissor, e-mail, segundo
telefone, endereço em partes e, do responsável, telefone, nascimento, trabalho.
- Entra como **pré-matrícula**, com contador no menu.
- **Consentimento de dados separado** dos três termos (LGPD, art. 14): para
  menor, o texto muda e quem autoriza é o responsável. Fica gravado com a data,
  **sem o IP**.
- Protegido por campo-isca, 5 envios por hora por endereço, corpo de até 32 KB
  e validação completa no servidor (CPF com dígito verificador, datas, UF).
- Foto e comprovante continuam pelo WhatsApp: depois de enviar, aparece um
  botão que abre a conversa já com o nome do aluno.

**A política de privacidade foi reescrita.** Ela dizia "o formulário do site não
guarda nada aqui" — deixou de ser verdade, e texto de privacidade errado é a
primeira coisa que uma fiscalização confere. A página de matrícula dizia o
mesmo, e também mudou.

### Correções que vieram junto

- **`[hidden]` não escondia nada no site.** `.field { display: grid }` vence o
  `hidden` do navegador — e o bloco de RG/CPF de adulto **aparecia para
  criança desde que a página existe**. Regra global `[hidden] { display: none
  !important }`. Achado olhando a tela; agora é teste.
- O formulário de matrícula ganhou `method="post"`: se o JavaScript falhasse,
  ele enviaria por GET, com CPF e endereço na URL — e no log do nginx.
- A lista de alunos no celular rola de lado em vez de espremer o nome.

### Para quem opera

- `PORT`, `FF_DATA` e `FF_BACKUPS` passam a ser lidos do ambiente. Sem eles,
  nada muda.
- Nova suíte `testar-gestao.js` (79 conferências, sobe o próprio servidor com
  banco temporário). `testar.js` foi de 245 para 254 e aceita `PORT`/`FF_DATA`.
- Depois do deploy: passo **8** do `DEPLOY.md` (assinaturas, turmas, usuários).

## 1.19.0 — 2026-08-26 · o Feed aceita vídeo

A matéria do Feed pode ter **foto ou vídeo** na capa. No painel, o campo da
capa ganhou o botão "Enviar vídeo" ao lado do "Enviar foto" (MP4/WEBM, até
120 MB, com o progresso no próprio botão); o resto o Publicar resolve sozinho,
pela extensão do arquivo.

- **Na lista do Feed**, matéria em vídeo mostra uma **capa genérica** —
  `assets/img/capa-video.svg`, nas cores da academia — com o selo "▶ vídeo".
  Um `<video>` por cartão faria o navegador baixar metadados de todos ao mesmo
  tempo; o cartão é só a porta de entrada.
- **Dentro da matéria**, no lugar exato onde ficaria a foto, entra o player com
  controles e `preload="metadata"`: baixa só o cabeçalho, para quem abriu a
  matéria a fim de ler não puxar o vídeo inteiro sem querer.
- **O `pickVideo` do painel virou um só para os dois usos** (o vídeo da
  Estrutura e a capa da matéria). Duas cópias teriam de acompanhar o mesmo
  contrato do `/api/upload-video`, e a que ficasse para trás falharia num
  detalhe só no dia do envio.
- **`og:image` passou a ser sempre absoluto.** Capa do Unsplash já vinha com
  domínio, mas foto enviada pelo painel saía como `/assets/…` — caminho
  relativo ali é descartado pelo WhatsApp e pelo validador. Valia para foto
  local desde sempre; com vídeo, aconteceria em toda matéria.

A rota de upload e a pasta `assets/video/` já existiam (vídeo da Estrutura),
com o `.gitignore` e o cofre do `deploy.sh` cobrindo os arquivos.

## 1.18.0 — 2026-08-19 · os links legais saem da barra e viram coluna do rodapé

A barra inferior acumulava quatro assuntos espremidos numa linha: ©/CNPJ,
Privacidade, Preferências de cookies, Área da equipe e o crédito. Na **home**,
os três links viraram a coluna **"Institucional"** — quarta coluna do grid do
rodapé, ao lado de Atendimento — e a barra ficou só com o © e o crédito.

- Privacidade e Área da equipe estão escritos no template; o **Preferências de
  cookies continua nascendo no JavaScript** (`linksRodape`), porque ele é um
  botão que só faz sentido com script (reabre o banner de consentimento — LGPD).
  Na coluna, ele entra antes do link da equipe: os assuntos do visitante ficam
  juntos e o atalho interno fecha a lista.
- As **páginas internas** têm rodapé reduzido, sem colunas — nelas tudo segue
  na barra, como antes. O `linksRodape` cobre os dois mundos sozinho.
- O botão de cookies na coluna é estilizado como os links vizinhos (bloco,
  sem borda, hover ciano) — botão por natureza, item de lista para quem lê.

De quebra: o banco de desenvolvimento ainda tinha o WhatsApp de fábrica nos
dois campos, então toda conferência local mostrava `5587000000000` (derivação
do display placeholder) e parecia que a 1.17.1 não tinha pegado. Gravado o
número público real da academia no admin local — o mesmo que já está em
produção — e o botão flutuante local passou a abrir `wa.me/5587996048212`.

## 1.17.1 — 2026-08-19 · o botão do WhatsApp abria conversa com número que não existe

O painel tem dois campos para o WhatsApp: o número **cru** (que vira o link
`wa.me`) e o de **exibição** (que aparece escrito no site). Em produção o
cliente atualizou o de exibição e o cru ficou com o valor de fábrica — e o
botão flutuante, que nasce do `config.js` gerado a partir do campo cru, abria
conversa com `5500000000000`. Nenhum erro em tela nenhuma.

Agora o publish inteiro decide o número numa função só (`numeroZap`): o campo
cru vale quando foi de fato preenchido; de fábrica ou vazio, o número é
**derivado do campo de exibição** — dígitos, com o 55 na frente quando faltar.
Aplicada nos cinco pontos que usavam o campo cru direto: o telefone do
JSON-LD, os `wa.me` das páginas e dos moldes do blog, o `config.js` do botão
flutuante e a página de matrícula. Provado reproduzindo o cenário de produção
num banco de ensaio: cru de fábrica + exibição real → tudo saiu com o real.

## 1.17.0 — 2026-08-19 · acesso da equipe no rodapé + o pacote SEO do Sentinela

### Área da equipe

Todo rodapé ganhou o link **"Área da equipe"** para o `/admin/` — discreto, no
cinza do rodapé, com `rel="nofollow"` para o Google não gastar rastreio numa
porta de login.

### SEO e compartilhamento (11 pendências do LA Sentinela, 19/08)

- **/privacidade/** ganhou `og:image` (a imagem padrão do site, 1200×630) e
  `og:description` — era a única página cujo link colado no WhatsApp saía sem
  cartão.
- **Toda imagem gerada sai com `width`/`height`**: mosaico da Estrutura, cards
  do blog (home e /blog/) e capa da matéria. Upload local é medido no arquivo;
  imagem remota leva a caixa do card como reserva. É o que impede a página de
  "pular" quando a foto chega (CLS).
- **Unsplash forçado a WebP** (`fm=webp`) nos templates e nos geradores — o
  `auto=format` só entregava WebP a quem pedisse, e rastreador não pede.
  Upload local continua no formato de origem (sem conversor no servidor).
- **Estratégia de carga explícita em toda imagem**: lazy abaixo da dobra (já
  era), e `fetchpriority="high"` no logo do cabeçalho e na capa da matéria —
  que são a primeira pintura da página e não podem esperar.
- **Títulos dentro de 62 caracteres**: home (79→56, com "Natação" e "Caruaru"
  preservados), /blog/ (66→45) e o sufixo das matérias encurtado para
  "— Forms Fitness".
- **BreadcrumbList (JSON-LD)** nas internas: /blog/, cada matéria (gerado no
  publish, com o título dela), /matricula/ e /privacidade/. A /busca/ ficou de
  fora de propósito: é noindex, e dado estruturado ali mandaria dois recados
  contrários ao Google.
- **Hierarquia do /blog/ consertada**: os cards da listagem agora são H2 sob o
  H1 da página (na home continuam H3, sob o H2 da seção). O visual não muda —
  o estilo é da classe.
- **Article (schema)**: o post que faltava era um gerado antes de o schema
  existir; a republicação regenera todos — 9/9 com Article + BreadcrumbList.

### Correções de quebra própria

- `.map(postCard)` entregava o ÍNDICE do map como nível de título e a home
  saiu com `<h0>`/`<h1>`/`<h2>` nos cards — o clássico `map(parseInt)`. Arrow
  explícita, e o comentário no código avisa o próximo.
- `APP_VERSION` do server.js estava em 1.15.0 com o package.json em 1.16.1 —
  o painel mostrava versão atrasada. Alinhados em 1.17.0.
