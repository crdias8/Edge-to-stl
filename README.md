# Nana Tool — versão 2.2

Programa que pega uma imagem, encontra o contorno e gera um arquivo **STL** para impressão 3D.

Funciona inteiro no navegador, sem instalação e sem internet: basta abrir o `index.html`.

As versões anteriores continuam disponíveis:
[`versoes/v1/`](versoes/v1/) (https://crdias8.github.io/Edge-to-stl/versoes/v1/) e
[`versoes/v2.0/`](versoes/v2.0/) (https://crdias8.github.io/Edge-to-stl/versoes/v2.0/) e
[`versoes/v2.1/`](versoes/v2.1/) (https://crdias8.github.io/Edge-to-stl/versoes/v2.1/).

## Novidades da versão 2.2

- **Janelas lado a lado**: em tela larga, "imagem original + contorno", "imagem preta" e "pré-visualização 3D"
  ficam uma ao lado da outra. As divisórias entre elas podem ser arrastadas (ou ajustadas com as setas do
  teclado); duplo clique numa divisória volta ao tamanho padrão. O tamanho escolhido fica salvo.
  A divisória da pré-visualização aumenta/diminui as duas imagens igualmente; a divisória entre as imagens
  muda só as duas imagens, sem mexer na pré-visualização. Cada janela de imagem ocupa só a largura de que a
  imagem precisa, sem espaço vazio entre os cards: o que sobra fica para a pré-visualização. Isso vale
  também ao mudar o zoom das imagens.
- **Menus recolhidos ao entrar**: só o card "1 imagem" começa aberto.
- **Menu vertical / menu horizontal**: chave no cabeçalho. No horizontal, os cards ficam numa faixa logo
  abaixo do cabeçalho e as janelas usam a largura toda. A escolha fica salva.
- **Juntar peças** (card 6): edite várias imagens, uma após a outra, e baixe todas em um único STL.

## Novidades da versão 2.1

- **Linhas do STL contínuas**: o contorno é suavizado antes de gerar a peça e a parede é calculada com a
  distância exata até essa linha lisa. Acabam os pequenos desvios (serrilhado dos pixels) que deixavam a
  impressão lenta; o arquivo também fica com bem menos triângulos.
- Novo campo **Suavizar linhas (px)** no card STL.

## Novidades da versão 2.0

- As duas imagens e a pré-visualização 3D cabem na tela sem rolagem; a divisória entre elas pode ser arrastada.
- Zoom de 10% e 25% (o quadro e o card encolhem junto).
- Polígono para **diminuir** a área, desenho **à mão livre** e **arredondamento dos vértices**.
- **Fechar falhas do traço** e **ver a original em preto e branco**, para desenhos em fundo branco com preenchimento branco.

## Como usar

A coluna de ferramentas rola separada das imagens, e cada card pode ser recolhido pela setinha ao lado do título.
Só uma ferramenta fica ativa por vez: recolher um card desliga a ferramenta dele, e acionar um controle de
outro card (botão, caixa ou slider) desliga a ferramenta que estava em uso.
No canto superior direito há um botão liga-desliga para o tema claro/escuro (a escolha fica salva no navegador).

1. **Imagem**: clique na caixa (ou arraste/cole uma imagem). Aceita PNG, JPG, WEBP, BMP, GIF etc.
2. **Remover fundo** (opcional):
   - **Transparência do fundo removido (%)** (padrão 25%): só visual, mostra a imagem original na área removida como referência;
   - **Clicar no fundo**: cada clique remove a região de cor parecida com o ponto clicado;
   - **Clicar no que fica**: protege a cor clicada e mantém só as regiões marcadas;
   - **Detectar fundo pela borda**: usa a cor predominante da borda da imagem;
   - **Cor do fundo**: escolhe uma cor e remove todos os pixels parecidos com ela;
   - **Tolerância de cor (%)**: quanto a cor pode variar e ainda ser fundo;
   - **Só a região ligada ao clique**: remove só a área contínua (desmarcado, remove a cor na imagem inteira);
   - **Contorno = tudo que não é fundo**: usa a forma recortada como contorno. Nesse modo, no card Contorno,
     o **limiar** ajusta a borda da forma (50% = borda original; maior aumenta, menor encolhe), a
     **suavização** arredonda a borda e "objeto mais claro" inverte a seleção. Desmarcado, o limiar normal
     é aplicado só sobre o que sobrou depois de remover o fundo.

   O fundo removido aparece semitransparente sobre um quadriculado. Há **Desfazer** e **Limpar**, e cada marcação pode ser apagada no "×".
3. **Contorno**: o programa calcula um limiar automático (Otsu) e mostra:
   - à esquerda, a imagem original com o contorno em vermelho;
   - à direita, a **imagem preta** com o contorno preenchido em branco.

   Cada ajuste tem um slider e uma caixa para digitar o valor:
   - **Limiar (%)**: define o que é objeto e o que é fundo;
   - **Objeto é mais claro que o fundo**: inverte a seleção;
   - **Suavização (px)**: desfoca a imagem antes do limiar (bordas mais lisas, menos ruído);
   - **Manchas menores que (px²)**: apaga objetos pequenos;
   - **Fechar falhas do traço (px)**: para objetos que são só um traço escuro (desenho em fundo branco com
     preenchimento branco); fecha aberturas do traço até esse tamanho para o interior poder ser preenchido;
   - **Ignorar contornos internos**: preenche o interior (some com olhos, boca e outros traços de dentro);
   - **Somente o maior objeto**: descarta o resto;
   - **Ver a original em preto e branco**: mostra a imagem como o limiar a enxerga.

   **Zoom**: no título de cada imagem há lupas de aumentar e diminuir (de 10% a 800%) e um botão de ajustar
   (100% = imagem inteira no quadro; abaixo disso o quadro encolhe). Também funciona com Ctrl + roda do mouse.
   As duas imagens rolam juntas. A divisória entre as imagens e a pré-visualização 3D pode ser arrastada.
4. **Polígono**: escolha **+ Aumentar área** ou **− Diminuir área**, e **Linhas (cliques)** ou **Mão livre**.
   Escolher um desses botões já liga o desenho (e desliga "Clicar no fundo"/"Clicar no que fica").
   O lado retirado/adicionado é o que fecha a **menor área**; se quiser o outro, use **Trocar lado do último**.
   O **arredondamento dos vértices** (0–100%) deixa a linha orgânica, sem cantos (vale também para os já desenhados).

   Mão livre: aperte o botão do mouse em qualquer lugar, desenhe a forma arrastando e solte. A forma se fecha
   sozinha (com uma reta até o começo) e é somada ou retirada da imagem preta — não precisa ancorar no contorno.

   Linhas: clique em **Desenhar** e depois:
   - clique em um ponto do **contorno** (linha vermelha) — o ponto gruda no contorno mais próximo;
   - se quiser, clique fora da linha para pontos intermediários;
   - termine clicando **em cima** do contorno (aparece um círculo amarelo). Dá para fechar só com
     dois pontos, os dois sobre o contorno. Também dá para usar **Concluir**.

   A área entre o polígono e o contorno é adicionada à imagem preta (ou retirada, no modo diminuir). Ela é fechada pelo caminho
   mais curto ao longo do contorno; se quiser o outro lado, use **Trocar lado do último**.
   Também dá para **desfazer** e **limpar**. Atalhos: `Esc` cancela e `Backspace` apaga o último ponto.
5. **STL**:
   - **Largura real da imagem (mm)**: define a escala (a altura da imagem é proporcional);
   - **Tipo de peça**: só a borda (uma parede que segue o contorno) ou o sólido preenchido;
   - **Espessura da borda (mm)** (padrão 0,8) e **posição** (para dentro, centralizada ou para fora do
     contorno; padrão "para fora");
   - **Altura (mm)** da extrusão (padrão 14);
   - **Espessamento da base (mm)** (0 = desligado) e **Altura do espessamento da base (mm)** (padrão 2; só fica habilitada com espessamento maior que 0): engrossa
     só a parte de baixo da borda, sempre para o lado de fora. A base fica com a espessura total indicada
     até a altura do espessamento da base; acima dela a peça mantém a espessura da borda. O lado de dentro não muda.
     O espessamento precisa ser maior que a espessura da borda, e a altura dele menor que a altura da peça;
   - **Suavizar linhas (px)** (padrão 2): tira o serrilhado dos pixels para as linhas saírem contínuas.
     0 deixa as linhas exatamente como os pixels; valores maiores arredondam mais os cantos.

   Clique em **Gerar STL**: aparece uma pré-visualização 3D (arraste para girar, role para dar zoom).
   Depois clique em **Baixar STL**.

6. **Juntar peças** (para imprimir várias imagens de uma vez):
   - edite a imagem e clique em **Adicionar peça atual** (usa os ajustes do card STL);
   - carregue a próxima imagem no card 1, ajuste e adicione de novo — quantas quiser;
   - em cada peça dá para escolher o número de **cópias** ou tirá-la da montagem (×);
   - **Largura (X)** e **comprimento (Y) da mesa** e **Espaço entre as peças**: cada peça nova vai para o
     primeiro lugar livre; **Organizar automaticamente** reorganiza todas;
   - na aba **Mesa** da janela de pré-visualização, as peças aparecem vistas de cima. Clique numa peça
     para escolhê-la:
     - **arraste** para mudar a posição;
     - a **alça redonda** gira em qualquer ângulo (com Shift, de 15 em 15°); duplo clique gira 90°;
     - as **alças dos cantos** redimensionam mantendo a proporção (com Shift, de 5 em 5%). A largura ×
       comprimento aparece ao vivo. Ao soltar, a peça é refeita no novo tamanho, e a borda continua com a
       espessura escolhida no card STL;
     - teclado: setas movem 1 mm (Shift: 10 mm), R gira 15°, + e − mudam o tamanho, Esc tira a seleção.

     Peças fora da mesa ou se tocando ficam em vermelho;
   - **Ver montagem em 3D** mostra o resultado e **Baixar montagem** salva tudo em um único `montagem.stl`.

## Como funciona

- A imagem é reduzida para no máximo 1000 px e convertida para tons de cinza; aplica-se o limiar e os
  filtros escolhidos para formar a máscara (imagem preta).
- Para o STL, o contorno da máscara é extraído com precisão sub-pixel e **suavizado ao longo da linha**
  (filtro gaussiano), o que remove o serrilhado dos pixels. Um **campo de distância com sinal** gera a
  parede com a espessura exata em mm; perto das linhas a distância é calculada de forma exata até o contorno
  liso, para que as paredes também saiam contínuas.
- Os contornos são extraídos com *marching squares* (precisão sub-pixel), simplificados (Douglas–Peucker),
  organizados em contornos externos e furos e triangulados (*ear clipping* com pontes para os furos).
- A malha é extrudada (tampa de cima, tampa de baixo e paredes laterais) e salva em STL binário.
  A malha gerada é fechada (*watertight*), pronta para o fatiador.

## Arquivos

- `index.html` — interface;
- `app.js` — lógica da interface, ferramenta de polígono e pré-visualização 3D;
- `core.js` — processamento de imagem, contornos, triangulação e geração do STL (sem dependências).
