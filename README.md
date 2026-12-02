# Edge to STL

Programa que pega uma imagem, encontra o contorno e gera um arquivo **STL** para impressão 3D.

Funciona inteiro no navegador, sem instalação e sem internet: basta abrir o `index.html`.

## Como usar

1. **Imagem**: clique na caixa (ou arraste/cole uma imagem). Aceita PNG, JPG, WEBP, BMP, GIF etc.
2. **Contorno**: o programa calcula um limiar automático (Otsu) e mostra:
   - à esquerda, a imagem original com o contorno em vermelho;
   - à direita, a **imagem preta** com o contorno preenchido em branco.

   Ajuste:
   - **Limiar**: define o que é objeto e o que é fundo;
   - **Objeto é mais claro que o fundo**: inverte a seleção;
   - **Suavização**: desfoca a imagem antes do limiar (bordas mais lisas, menos ruído);
   - **Remover manchas**: apaga objetos pequenos;
   - **Preencher o interior do contorno**: preenche os furos;
   - **Somente o maior objeto**: descarta o resto.
3. **Aumentar polígono**: clique no botão e depois:
   - clique em um ponto do **contorno** (linha vermelha) — o ponto gruda no contorno mais próximo;
   - clique nos pontos intermediários;
   - termine clicando perto do contorno de novo (aparece um círculo amarelo), ou use **Concluir**.

   A área entre o polígono e o contorno é adicionada à imagem preta. Ela é fechada pelo caminho
   mais curto ao longo do contorno; se quiser o outro lado, use **Trocar lado do último**.
   Também dá para **desfazer** e **limpar**. Atalhos: `Esc` cancela e `Backspace` apaga o último ponto.
4. **STL**:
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
