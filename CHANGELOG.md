# Mudanças

## 0.6.1

Emissão em lote.

- Tela "Várias notas de uma vez": uma lista editável de notas, montada a partir dos clientes, com valor e descrição ajustáveis em cada linha.
- Atalhos para trazer clientes: os que faltam no mês, os da última competência do mês anterior e todos. Também dá para repetir o mesmo cliente, acrescentar tomador novo e preencher valor ou descrição de todas as linhas marcadas de uma vez.
- Planilha colada ou arquivo `.csv` entram na mesma lista. Cliente já conhecido só precisa de documento e valor.
- Emitir todas as notas mensais que faltam no mês com uma conferência só.
- Aviso quando a descrição cita um mês diferente do mês da competência.
- A lista inteira é validada antes do envio. Linhas com erro ficam fora e linhas para tomador que já tem nota no mês vêm desmarcadas.
- O motor só começa quando a quantidade e o total confirmados batem com a seleção.
- O lote fica guardado em disco: dá para parar e continuar sem repetir nota. Ele para sozinho em erro de rede, de numeração ou de certificado, em erro transitório da Receita e depois de três rejeições seguidas.
- A competência do lote pode ser de um mês anterior, para fechar o mês que passou.
- A demonstração pública ganhou o botão "Instalar com o Claude", que abre uma conversa nova no Claude com o pedido de instalação já preenchido. Copiar o pedido continua disponível.
- Três ferramentas novas para a conversa: `nfse_lote_previa`, `nfse_lote_emitir` e `nfse_lote_ver`.
- A demonstração pública ganhou um segundo cliente mensal e a tela de lote.

Limites: até 200 notas por lote; a rejeição e o erro transitório da Receita dentro de um lote foram testados só pela lógica, porque o ambiente simulado sempre autoriza.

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
