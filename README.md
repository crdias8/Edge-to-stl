# Nana Tool

Programa que pega uma imagem, encontra o contorno e gera um arquivo **STL** para impressão 3D.

Funciona inteiro no navegador, sem instalação e sem internet: basta abrir o `index.html`.

## Como usar

A coluna de ferramentas rola separada das imagens, e cada card pode ser recolhido pela setinha ao lado do título.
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
   - **Preencher o interior do contorno**: preenche os furos;
   - **Somente o maior objeto**: descarta o resto.

   **Zoom**: no canto de cada imagem há lupas de aumentar e diminuir e um botão de ajustar à tela
   (também funciona com Ctrl + roda do mouse). As duas imagens rolam juntas.
4. **Aumentar polígono**: clique no botão e depois:
   - clique em um ponto do **contorno** (linha vermelha) — o ponto gruda no contorno mais próximo;
   - se quiser, clique fora da linha para pontos intermediários;
   - termine clicando **em cima** do contorno (aparece um círculo amarelo). Dá para fechar só com
     dois pontos, os dois sobre o contorno. Também dá para usar **Concluir**.

   A área entre o polígono e o contorno é adicionada à imagem preta. Ela é fechada pelo caminho
   mais curto ao longo do contorno; se quiser o outro lado, use **Trocar lado do último**.
   Também dá para **desfazer** e **limpar**. Atalhos: `Esc` cancela e `Backspace` apaga o último ponto.
5. **STL**:
   - **Largura real da imagem (mm)**: define a escala (a altura da imagem é proporcional);
   - **Tipo de peça**: só a borda (uma parede que segue o contorno) ou o sólido preenchido;
   - **Espessura da borda (mm)** e **posição** (para dentro, centralizada ou para fora do contorno);
   - **Altura (mm)** da extrusão.

   Clique em **Gerar STL**: aparece uma pré-visualização 3D (arraste para girar, role para dar zoom).
   Depois clique em **Baixar STL**.

## Como funciona

- A imagem é reduzida para no máximo 1000 px e convertida para tons de cinza; aplica-se o limiar e os
  filtros escolhidos para formar a máscara (imagem preta).
- Para o STL, a máscara é ampliada e suavizada; um **campo de distância com sinal** (transformada de
  distância euclidiana) gera a parede com a espessura exata em mm.
- Os contornos são extraídos com *marching squares* (precisão sub-pixel), simplificados (Douglas–Peucker),
  organizados em contornos externos e furos e triangulados (*ear clipping* com pontes para os furos).
- A malha é extrudada (tampa de cima, tampa de baixo e paredes laterais) e salva em STL binário.
  A malha gerada é fechada (*watertight*), pronta para o fatiador.

## Arquivos

- `index.html` — interface;
- `app.js` — lógica da interface, ferramenta de polígono e pré-visualização 3D;
- `core.js` — processamento de imagem, contornos, triangulação e geração do STL (sem dependências).
