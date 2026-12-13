# Mudanças

## 0.5.4

- Instalação por um pedido pronto: a demonstração pública ganhou o botão "Copiar pedido de instalação", e o mesmo texto fica em `dist/PEDIDO.txt`. O pedido fixa a versão e o SHA-256 do app.
- A skill passa a ser opcional e publica o app com o título que o arquivo traz ("Emissor NFS-e aberto").
- O motor não mudou em relação à 0.5.3, além do número da versão.

## 0.5.3

Primeira versão publicada.

- App instalável com cinco áreas: Início, Emitir nota (três passos), Notas e clientes, Rotina contábil e Ajustes.
- Ambientes Simulado, Produção Restrita e Produção (bloqueada até o usuário liberar).
- Leitura das notas na Receita com novas tentativas por lote e espera de uma hora quando está em dia.
- Clientes recorrentes e proposta de regime e percentual de tributos a partir da última nota lida.
- Servidor MCP para emitir e consultar notas pela conversa.
- Começo sem empresa cadastrada e demonstração com dados fictícios fora do app instalado.

Limites conhecidos: as notas recebidas são apenas contadas; só Simples Nacional (ME/EPP) e MEI; a Rotina contábil estima pelo Anexo III.
