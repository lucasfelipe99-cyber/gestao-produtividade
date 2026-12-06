# Padrão iComm — Anúncio de alta performance

Base de todos os agentes. Cada agente segue o pilar dele (os guias de cada agente trazem as regras práticas). Este documento explica **o porquê**. Leia pelo sistema em `GET /api/agente/padrao`.

Fonte: aula "Anúncio de Alta Performance — Mercado Livre" da iComm. Ela se baseia na Central de Vendedores e na API de categorias do Mercado Livre e na JoomPulse, com consulta em 29/11/2026. As regras valem para o Mercado Livre. Na Shopee e na Magalu, use a mesma lógica com os limites e campos de cada canal (bloco `campos` da API).

---

## Os 8 pilares

| # | Pilar | Função | Agente responsável |
|---|---|---|---|
| 1 | Título | Ser encontrado | Título e descrição |
| 2 | Palavras-chave | Ser encontrado | Título e descrição (com a JoomPulse) |
| 3 | Ficha técnica e Modelo | Ser encontrado (filtros) | Ficha técnica do produto (base) + Título e descrição (ficha da plataforma) |
| 4 | Foto de capa | Ser clicado | Fotos |
| 5 | Galeria de fotos | Convencer | Fotos |
| 6 | Clips | Convencer | Clips |
| 7 | Afiliados | Tráfego + conteúdo | Ads / Clips |
| 8 | Descrição e condições | Decidir | Título e descrição (descrição) + gestor (condições) |

## Como o Mercado Livre decide quem aparece

1. **Dados do produto completos:** o anúncio é achado pelos filtros, e a qualidade sobe.
2. **Categoria correta:** na categoria errada, o produto quase não é encontrado.
3. **Fotos de qualidade:** anúncio com fotos fora dos requisitos não fica entre os primeiros.
4. **Catálogo:** anúncios de catálogo aparecem primeiro.
5. **Preço competitivo:** desconto pode levar o anúncio à seção de Ofertas.
6. **Reputação:** reputação vermelha tem menos exposição.

## O que os mais vendidos têm (JoomPulse)

Comparação dos produtos que vendem mais de 1.000 unidades por mês com os que vendem de 1 a 50 por mês:
- **+33% de fotos:** 7,7 contra 5,8 em média.
- **2x mais presença no catálogo:** 54% contra 27%.
- Os títulos dos mais vendidos **começam pelo produto**, trazem **a marca** e **o modelo** e têm **a especificação que decide a compra** (550W, 240GB, 300g, Cano Médio).

---

## Pilar 1 — Título

**Para que serve:** para ser encontrado, porque o buscador compara a busca com o título e a ficha. Também para ser escolhido, porque no celular aparecem só as primeiras palavras. E para ser entendido: em 1 segundo o comprador precisa saber o que é.

**Limite:** 60 caracteres na maioria das categorias (Celulares: 150). Use sempre o limite que vem da API (`campos.limites.titulo_max`).

**A fórmula oficial:** **Produto + Marca + Modelo + Especificação técnica principal.**
- **Produto:** o que é, na palavra que o comprador usa ("Liquidificador", não "Mixer de bancada").
- **Marca:** a marca original. Se não houver, o produto é genérico, e isso se informa na ficha.
- **Modelo:** o nome específico do produto (L-99 FB, Veloz 3, A400).
- **Especificação:** o dado técnico que diferencia (550W, 128GB, 300g, 2,2L).

**Fórmulas por tipo de produto:**

| Tipo | Estrutura | Exemplo |
|---|---|---|
| Eletro / eletrônico | Produto + Marca + Modelo + Potência/Capacidade | Liquidificador Mondial L-99 FB 550W 2,2L |
| Moda / calçados | Produto + Gênero + Marca + Modelo + Uso | Tênis Masculino Olympikus Veloz 3 Corrida |
| Suplementos | Produto + Tipo + Marca + Peso + Rendimento | Creatina Monohidratada Next10 300g 60 Doses |
| Acessórios compatíveis | Produto + "para/compatível com" + Marca/Modelo | Capa para iPhone 15 Pro Silicone |
| Marca própria / genérico | Produto + Atributo-chave + Benefício + Uso | Camisa Social Masculina Slim Fit Passa Fácil |
| Kits e packs | Kit + Quantidade + Produto + Marca + Atributo | Kit 6 Pares Meias Lupo Algodão Cano Médio |

**As 5 regras oficiais:**
1. **Seja claro:** estrutura simples. Inclua a marca original ou indique que é genérico. O título precisa bater com a ficha (gênero, voltagem, quantidade).
2. **Não repita informação:** o que já está no anúncio não ajuda o posicionamento. "Usado" e "recondicionado" não vão no título.
3. **Use variações:** cor e tamanho não vão no título quando há variações. Eles viram variações do mesmo anúncio.
4. **Nada de serviços:** frete grátis, devolução e parcelamento o Mercado Livre já mostra.
5. **Não cite promoção:** "oferta", "promoção" e "desconto" não melhoram a posição. O ML já destaca o % de desconto.

**Erros comuns:** palavras grudadas ("800mlgarrafa"), "Oferta" no título, acento errado e parênteses, sabor ou cor no título quando há variações.

**Checklist do título:**
1. Começa com o nome do produto, na palavra que o comprador usa.
2. Tem a marca, ou o produto é marcado como genérico na ficha.
3. Tem o modelo, se o produto tiver um.
4. Tem a especificação que decide a compra (potência, peso, capacidade).
5. Cabe no limite da categoria.
6. Não tem cor nem tamanho quando há variações.
7. Não tem frete, parcelamento, "oferta" ou "promoção".
8. Não tem palavras grudadas, erros de digitação ou símbolos à toa.
9. Bate com a ficha técnica (gênero, voltagem, quantidade).
10. Dá para entender o que é em 1 segundo.

---

## Pilar 2 — Palavras-chave

**Cabeça × cauda longa:** quanto mais específica a busca, menos concorrência. Exemplo: "tenis" tem 776 mil anúncios, e "tenis ortopedico feminino" tem 3.850. A cauda longa é a busca de quem já sabe o que quer: converte mais e concorre menos.

**As 3 fontes:**
1. **A barra de busca do ML:** o autocompletar mostra como o comprador completa a busca, com marca, modelo, uso, material e tipo.
2. **Buscas em alta (JoomPulse):** o que está sendo mais buscado na categoria e quantos anúncios disputam cada busca. Busca em alta com pouca concorrência é oportunidade.
3. **A própria busca:** as buscas relacionadas (que mostram os concorrentes), os filtros que o ML aplica (que vêm da ficha) e como os 10 primeiros escrevem o título.

**Onde colocar cada palavra:**

| Lugar | O que vai |
|---|---|
| Título | Produto, marca, modelo, especificação principal |
| Ficha técnica | Tudo que vira filtro: voltagem, material, capacidade, gênero, sabor |
| Variações | Cor, tamanho, sabor, voltagem, quando há opções |
| Descrição | Uso, benefícios, perguntas frequentes, conteúdo da caixa |
| Fotos e clips | A prova visual do que o texto promete |

**Método em 5 passos:**
1. **Coletar:** barra de busca, JoomPulse, buscas relacionadas e títulos dos 10 primeiros.
2. **Limpar:** tirar marcas de terceiros, erros de digitação e o que o produto não tem.
3. **Agrupar:** produto, marca, modelo, especificação, uso, público.
4. **Priorizar:** busca em alta, pouca concorrência e que bata com o produto.
5. **Distribuir:** o essencial no título, os filtros na ficha, as opções nas variações, o resto na descrição.

**Nunca** use marca de outra empresa para pegar busca ("tipo Nike", "réplica"): isso viola as regras de propriedade intelectual e pode derrubar o anúncio. Para acessórios, use "para" ou "compatível com". Erro de digitação que é muito buscado ("mundial" em vez de Mondial) também não entra no título.

---

## Pilar 3 — Ficha técnica e campo Modelo

**O que é:** as "Características do produto", campos padronizados por categoria. O comprador vê, e o buscador usa. Quanto mais completas, maior a exposição. Cada filtro da lateral da busca é um campo da ficha: campo vazio deixa o anúncio fora do filtro. Se o concorrente preenche e você não, o anúncio dele fica mais completo que o seu. Use "Não se aplica" só quando a característica realmente não corresponde ao produto. Detalhes sem campo vão para a descrição.

**Os "nomes" do produto (o comprador busca por todos):**
- **Modelo:** o nome comercial que o fabricante dá (Veloz 3, Galaxy S10, L-99-FB). Não é a marca, não é a categoria, não é o SKU.
- **Modelo alfanumérico:** o código do fabricante (etiqueta, caixa, manual).
- **Linha:** a família de produtos da marca.
- **Versão / modelo detalhado:** a variação do modelo.
- Coloque o modelo **no título e na ficha**: um ajuda a busca, o outro ajuda o filtro. Busca pelo modelo é de comprador decidido, com pouca concorrência.
- **Sem campo Modelo** (ex.: suplementos): "Nome comercial" e "Linha" fazem esse papel.

**Código universal (GTIN/EAN):**
- É o número do código de barras, de 8 a 14 dígitos (EAN 13, UPC 12). Não é o SKU nem um código interno.
- Se estiver errado, o anúncio pode ser excluído e perder exposição. Se estiver vazio, o anúncio pode ser pausado. Sem código: marcar "Meu produto não o tem".
- Kit de produtos diferentes: um código por produto. Pack de produtos iguais: o código de 1 unidade. Variações: um código para cada.

**Checklist da ficha:**
1. Categoria certa (a ficha muda conforme a categoria).
2. Todos os obrigatórios preenchidos.
3. Modelo com o nome do fabricante.
4. Modelo alfanumérico, se a categoria pedir.
5. Campos que viram filtro (voltagem, material, gênero, uso, capacidade).
6. "Não se aplica" só quando não se aplica.
7. GTIN correto para cada variação.
8. Ficha coerente com o título e as fotos.

---

## Pilares 4 e 5 — Fotos

Segundo o Mercado Livre, quem melhorou as fotos teve **de 15% a 30% a mais de faturamento**. O máximo é **12 fotos por anúncio**.

**Faça:**
- Fundo branco digital.
- Produto centralizado ocupando cerca de 95% da imagem.
- 1200 × 1200 px, quadrada, focada e bem iluminada.
- Ângulos, contexto e embalagem só a partir da 2ª foto.
- Fotos próprias ou com autorização.

**Não faça:**
- Selos do ML ("Mais vendido", "Full", "MercadoLíder", "Oferta relâmpago").
- Marca d'água ou logo da loja.
- QR code, contato ou redes sociais.
- Bordas ou textos sem relação com o produto.
- Vários produtos juntos (use variações).

**Estrutura da galeria (ordem sugerida, a partir dos mais vendidos):**

| # | Foto | Função | Etapa |
|---|---|---|---|
| 1 | Capa | Fundo branco, produto inteiro | Atrair (busca) |
| 2 | Clip | Produto em uso | Convencer |
| 3 | Benefícios | O que o cliente ganha | Convencer |
| 4 | Diferenciais | O detalhe que só ele tem | Convencer |
| 5 | Medidas | Tamanho, peso, capacidade | Convencer |
| 6 | Quebra de objeção | A dúvida respondida | Decidir |
| 7 | Técnica | Tabela, composição, ficha | Decidir |
| 8 | Ambientada | Uso real, rotina | Decidir |
| 9 | Itens inclusos | O que vem na caixa | Decidir |
| 10 | Prova | Selo, laudo, garantia | Decidir |

**Cada tipo de foto:**
- **Capa:** a única imagem que aparece na busca; transforma impressão em clique. Fundo branco puro, produto inteiro, de frente ou em ¾, sem cortar, mostrando o que diferencia (copo cheio, cor, volume). Faça o **teste da miniatura**: reduzida ao tamanho de um polegar, ainda dá para saber o que é? Compare com as 10 primeiras da busca. Em moda, a peça vai sozinha na capa e a pessoa vestindo aparece a partir da 2ª foto.
- **Benefícios:** responde "o que eu ganho com isso?". Use de 3 a 5 benefícios com ícones, letra grande para o celular, só o que dá para provar. Transforme a característica em benefício (550W → tritura gelo rápido; filtro inox → suco sem bagaço). Um número grande por imagem também funciona.
- **Diferenciais e detalhes:** close no detalhe com seta, nome curto e 1 linha de benefício. Mostre encaixes, acabamento, material, botões, costuras e acessórios.
- **Medidas:** evita a devolução por "é menor do que eu pensava". Altura, largura e profundidade com cotas, peso e capacidade em destaque. Em moda, tabela por tamanho e como medir.
- **Quebra de objeção:** responde a dúvida que faria o cliente desistir. São 3 passos: a objeção real (das perguntas e avaliações), uma resposta curta e a prova. Exemplos: eletro (é bivolt? faz barulho? tem garantia?), moda (veste grande? desbota?), suplemento (é puro? engorda?), casa (cabe? precisa montar?), beleza (serve para meu tipo de pele?).
- **Técnicas e informativas:** tabela, composição, modo de uso em passos numerados com ícones, conteúdo da embalagem. A informação vai como imagem limpa, nunca foto torta do rótulo. O texto precisa bater com a ficha.
- **Ambientada / pessoa usando:** faz o cliente se imaginar com o produto, mostrando onde ele é usado, uma pessoa real usando e um objeto ao lado para dar escala.

**Galeria por categoria (o que não pode faltar):**

| Categoria | Fotos |
|---|---|
| Eletro / eletrônico | Capa · benefícios técnicos · detalhes · medidas · itens inclusos · voltagem |
| Moda | Peça sozinha · vestindo frente/costas/lado · close do tecido · tabela de medidas · cores |
| Calçados | Lateral · par · sola · solado em detalhe · pé calçado · tabela de numeração |
| Suplementos | Embalagem · benefícios · objeções · laudo/selo · tabela · modo de uso · rendimento |
| Casa e decoração | Produto isolado · ambientado · medidas · montagem · material |
| Beleza | Embalagem · textura · antes/depois permitido · modo de uso · composição |

---

## Pilar 6 — Clips

Anúncios com clips têm **até 2x mais vendas**, segundo a Central de Vendedores. Foto mostra, vídeo prova.

**Regras para aprovar:**
- Vertical 9:16, de 10 segundos a 1 minuto, com voz ou música própria.
- O produto do anúncio deve aparecer (num kit, todos os itens).
- Respeitar as zonas seguras dos botões.
- Local silencioso e bem iluminado.
- Cada vídeo vai para 1 anúncio só.

**É proibido:**
- Preço, oferta, cupom ou promoção.
- Telefone, endereço, redes sociais.
- Páginas do ML.
- Comparação sem base.
- Menores de idade.
- Vídeo, música ou imagem de terceiros.
- Imagens estáticas.
- Sorteios.
- Reenviar vídeo já publicado.

**6 formatos que vendem:**
- Apresentação/unboxing: mostra o produto de verdade.
- Tutorial: modo de uso.
- Resultado: desperta o desejo.
- Responde objeção.
- Rotina: o produto ambientado.
- Tamanho real: mostra as medidas.

**Roteiro-base de 30 s:**

| Tempo | Parte | O que mostrar |
|---|---|---|
| 0–3 s | Gancho | Uma pergunta, rosto e produto |
| 3–10 s | Produto | Close nos detalhes |
| 10–20 s | Uso | Ação real |
| 20–27 s | Objeção | Legenda grande |
| 27–30 s | Fechamento | "Tá aqui no anúncio", produto na tela |

---

## Pilar 7 — Afiliados

**Como funciona:**
1. Cria-se uma campanha na Central de Marketing (aberta ou exclusiva).
2. Define-se um % extra: o mínimo é 4%, e o ML sugere 8%.
3. O afiliado divulga com link e só recebe por venda válida: compra em até 24 h após o clique, sem cancelamento nem devolução em 60 dias.

**Requisitos do vendedor:** reputação amarela ou melhor, conta ativa há mais de 15 dias, sem dívidas.

**Do afiliado ao clip:**
1. Campanha exclusiva com 5 a 10 criadores do nicho.
2. Amostra do produto e roteiro de 30 s.
3. Publicação com o link de afiliado.
4. **Autorização por escrito** para usar o vídeo.
5. A versão sem link nem preço vira clip.
6. Medir as vendas e repetir.

**Custo:** 8% de afiliado equivale a um ACOS fixo de 8% nessas vendas, e só em venda válida. Coloque o % na precificação. A margem de contribuição depois do afiliado precisa continuar positiva. Comece com 8% numa campanha exclusiva e suba só para quem traz venda e conteúdo.

---

## Pilar 8 — Descrição e condições

**Descrição que converte:** termina o trabalho, respondendo a dúvida que sobrou, sem repetir a ficha. A estrutura:
1. **Abertura:** o que é e para quem.
2. **Benefícios:** em lista curta.
3. **Perguntas frequentes:** as objeções, com resposta.
4. **Modo de uso e cuidados.**
5. **O que vem na caixa.**
6. **Garantia e avisos.**

**Condições (decidem a disputa com quem vende igual):**
- **Catálogo:** aparece primeiro, e 54% dos produtos que vendem mais de 1.000 por mês estão nele.
- **Tipo de anúncio:** o Premium maximiza a exposição e parcela sem juros.
- **Envio:** frete grátis destaca na busca; Full e entrega rápida convertem mais.
- **Reputação:** despachar em 24 h, evitar cancelamentos e reclamações.

---

## Checklist completo (24 itens)

**Título e palavras-chave**
1. Produto + marca + modelo + especificação.
2. Dentro do limite da categoria.
3. Sem promoção, frete ou cor (quando há variações).
4. Com palavras da barra de busca.
5. Sem marca de terceiros.
6. Bate com a ficha.

**Ficha técnica**
1. Categoria certa.
2. Obrigatórios completos.
3. Modelo = nome do fabricante.
4. Campos de filtro preenchidos.
5. GTIN por variação.
6. "Não se aplica" só se não se aplica.

**Fotos e clips**
1. Capa com fundo branco, 1200 px.
2. De 8 a 12 fotos, cada uma com uma função.
3. Benefícios, objeção e medidas.
4. Sem selos do ML nem contato.
5. Clip 9:16 na galeria.
6. Gancho nos 3 primeiros segundos.

**Afiliados e condições**
1. Campanha de afiliados (mínimo 4%).
2. O % na precificação.
3. Autorização dos vídeos.
4. Descrição com perguntas frequentes.
5. Catálogo, tipo de anúncio e envio avaliados.
6. Reputação verde.
