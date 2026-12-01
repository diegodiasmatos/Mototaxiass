# Campanha de lançamento — dia 4

| Arquivo | O que é |
|---|---|
| `ARTE_LANCAMENTO_VAIRO.png` | Feed do Instagram, 1080 × 1350 |
| `ARTE_LANCAMENTO_VAIRO_STORIES.png` | Stories, 1080 × 1920 (textos fora das áreas cobertas pelo Instagram) |
| `VIDEO_TUTORIAL_INSTALACAO_VAIRO.mp4` | Tutorial de instalação, 43,5 s, 1080 × 1920, 30 fps, H.264 + AAC |
| `LEGENDA_PUBLICACAO_INSTAGRAM.md` | Legendas do post, dos stories e do tutorial + diferenças Android × iPhone |

## De onde vem cada coisa

- **Logotipo e cores:** o mesmo "V com estrada" e o amarelo-neon do app (`public/js/common.js`, `public/css/app.css`).
- **Telas no celular da arte:** capturas reais do app (passageiro: início, rota por ruas e escolha de categoria),
  rodando o mesmo código publicado com a base oficial de endereços e as **tarifas de produção** (R$ 6,00 e R$ 6,90).
  O mototaxista que aparece "disponível" é uma conta de demonstração local.
- **Gravações do vídeo:** feitas no **site de produção** (https://assis-mototaxi.fly.dev/), num Android emulado
  (Pixel 7, Chrome), só em páginas públicas, sem criar contas nem dados. A cena "aberto pelo ícone" usa o mesmo
  modo de tela do app instalado (sem o botão 📲 e sem o menu de telas).
- **Narração:** voz sintética em português (Piper, voz "faber", licença CC0), gerada aqui. Para a voz falar
  certo, o texto falado usa "Váiro" e "Assís, Xatobriã"; as legendas usam a grafia correta.
- **Música:** trilha original sintetizada aqui (`_producao/music.py`), sem amostras de terceiros.

## O que o vídeo NÃO mostra gravado (e por quê)

A janela de instalação do Chrome, o menu ⋮ e a tela inicial do Android são telas do próprio celular, fora do
site: não dá para gravá-las num navegador emulado. Em vez de desenhar uma imitação dessas telas, o vídeo mostra
**cartões de instrução** com os nomes reais das opções ("Instalar", "Instalar app", "Adicionar à tela inicial",
"Adicionar à Tela de Início") e o ícone verdadeiro do VAIRO.

Para a versão definitiva com a instalação gravada de verdade: no Android, abra o painel rápido →
**Gravar tela**, entre em `assis-mototaxi.fly.dev/baixar`, toque em **Instalar o app**, confirme e abra pelo
ícone. Envie o vídeo que a gravação entra no lugar dos cartões.

## Refazer

`_producao/`: `telas.cjs` (capturas do app local), `rec_prod.cjs` (gravações do site de produção),
`render.cjs studio/arte.html?f=post|story` (artes) e `render.cjs studio/tutorial.html <pasta>` (quadros do
vídeo, 30 fps), `music.py` (trilha). Montagem final com `ffmpeg` (narração com `adelay`, música com
*ducking* por `sidechaincompress`, `loudnorm` −14 LUFS).
