# Emissor NFS-e aberto

App para emitir NFS-e pelo padrão nacional (API da Sefin Nacional) a partir do seu computador, com o seu certificado A1, usando o Claude como tela e como assistente.

Não é um produto oficial da Receita Federal, do Emissor Nacional nem da Anthropic.

## O que ele faz

- Emite nota de serviço em três passos: para quem, o quê e quanto, conferir e emitir.
- Lê na Receita as notas que você já emitiu e aprende seus clientes recorrentes, serviços e valores.
- Mostra o que falta emitir no mês e avisa quando já existe nota para o mesmo tomador.
- Emite várias notas de uma vez: todas as mensais do mês ou as linhas de uma planilha, com uma conferência só e retomada se parar no meio.
- Permite emitir e consultar pela conversa com o Claude, sempre com prévia e confirmação.
- Estima faturamento, DAS e prazos do mês (Simples Nacional, Anexo III).

O certificado, a senha e as notas ficam só no seu computador. O app fala apenas com os servidores oficiais da NFS-e Nacional.

## Várias notas de uma vez

"Várias notas de uma vez", no Início e em "Emitir nota", abre uma lista editável:

- **Trazer clientes**: os que faltam no mês (mensais pendentes e quem costuma ter nota todo mês), os que tiveram a última nota no mês anterior, ou todos.
- **Ajustar na linha**: valor e descrição de cada nota. Um campo preenche o mesmo valor ou a mesma descrição em todas as linhas marcadas.
- **Acrescentar**: o mesmo cliente mais de uma vez, um tomador novo, ou as linhas de uma planilha (coladas do Excel ou do Google Planilhas, ou de um arquivo `.csv`).
- **Competência do lote**: hoje ou uma data anterior, para fechar o mês que passou.

Há também o atalho "Emitir as mensais", que leva direto à conferência das notas recorrentes que faltam.

Colunas aceitas na planilha: `documento`, `nome`, `valor`, `descricao`, `competencia` e `codigo` (código de tributação nacional). Também `nbs`, `email`, `cep`, `municipio` (código IBGE), `logradouro`, `numero`, `bairro` e `complemento`. Para cliente que já tem nota lida da Receita ou modelo salvo, bastam `documento` e `valor`: o resto vem da última nota dele.

O app valida cada linha, mostra a lista inteira e só envia depois de você confirmar a quantidade e o total. As notas saem uma a uma, porque a API nacional recebe uma nota por chamada. Linha com erro fica fora; linha para tomador que já tem nota no mês vem desmarcada. Se o lote parar (você mandou parar, a rede caiu, a Receita rejeitou três seguidas), ele fica guardado e continua do ponto em que parou, sem repetir nota. O limite é de 200 notas por lote.

## Estado desta versão

Versão 0.6.2. Foi testada com um ambiente simulado e com uma ponte que imita o app de desktop: instalação do zero, emissão simulada, leitura com falhas de conexão e empresa em branco.

Ainda falta validação ampla contra a Receita. Antes de emitir nota real, cada pessoa deve emitir uma nota na Produção Restrita, que não tem valor fiscal. A Produção vem bloqueada por isso.

## Como instalar

Você precisa de:

- app Claude para desktop (Windows ou Mac);
- Node.js com npm, em qualquer versão recente;
- certificado A1 da empresa (.pfx ou .p12) e a senha;
- CNPJ em município que emite pelo Emissor Nacional.

### Pelo pedido de instalação (recomendado)

1. Na demonstração pública do app, clique em "Instalar com o Claude": abre uma conversa nova no app Claude do desktop com o pedido já escrito. Ou copie o pedido abaixo (ele também está em `dist/PEDIDO.txt`) e cole em uma conversa nova.
2. Confira o pedido e envie.
3. O Claude baixa a versão fixada, confere a integridade do arquivo e cria o app na sua conta.
4. Abra o app criado no Claude para desktop, escolha "Instalar como app" e conceda o acesso ao computador.
5. No app, instale o motor e cadastre a empresa e o certificado. Comece pelo ambiente Simulado.

```text
Instale para mim o app "Emissor NFS-e aberto", versão v0.6.2. Ele é de código aberto: https://github.com/VCalazans/emissor-nfse

1. Baixe este arquivo, sem alterar nada: https://raw.githubusercontent.com/VCalazans/emissor-nfse/v0.6.2/dist/emissor-nfse.html
2. Confira o SHA-256 do arquivo baixado. Tem que ser 817dbcfe330e94153259a2cea6cbba5e29c7b0865fc774c3459adc749fff1c20. Se for diferente, pare e me avise.
3. Publique o arquivo como um artefato HTML meu, a partir do arquivo em disco e sem reescrever o conteúdo, com o título "Emissor NFS-e aberto". Declare nele a capacidade "desktop", sem configurações, e deixe o artefato privado.
4. Depois me diga para abrir o artefato no app Claude para desktop, escolher "Instalar como app" e conceder o acesso ao computador. Esses cliques são meus.
5. Em seguida me acompanhe na configuração, um passo de cada vez, esperando eu confirmar: instalar o motor pela tela do app (ele baixa o Node.js próprio se precisar), cadastrar a empresa, escolher o certificado, ler as notas da Receita e emitir uma nota de teste na Produção Restrita. Por fim, se eu quiser emitir pela conversa, me diga para clicar em "Ligar no Claude desktop", nos Ajustes do app, e depois fechar e abrir o Claude: o próprio app grava a ligação, você não edita a configuração do Claude por mim. Use como guia o arquivo skill/emissor-nfse/SKILL.md do mesmo repositório, na mesma versão. Se algo falhar, peça a mensagem que o app mostra.

Regras: nunca me peça a senha nem o arquivo do certificado na conversa, eu digito a senha só dentro do app. Toda nota passa por prévia e pela minha confirmação antes de ser emitida.

Estou ciente de que o app pede acesso total ao computador para ler o certificado e rodar o motor, e de que o motor baixa dependências pelo npm na primeira execução.
```

O app pede acesso total ao computador para ler o certificado e rodar o motor. Quem concede é você, no seu Claude.

### Pela skill (opcional)

A skill `dist/emissor-nfse.skill` faz a mesma instalação e ainda orienta o Claude na operação do dia a dia (emitir, copiar, consultar e cancelar notas pela conversa). Adicione-a ao seu Claude e peça: **"instale o emissor de NFS-e"**.

### Manual

1. Baixe `dist/emissor-nfse.html` da versão desejada e confira com `dist/SHA256SUMS`.
2. Peça ao seu Claude para publicar esse arquivo como um artefato seu, sem alterar o conteúdo, e declarar a capacidade `desktop`.
3. Abra o artefato no Claude desktop, instale como app, conceda a permissão e instale o motor pela tela.

### Só a conversa, sem o app

Para quem prefere terminal:

```bash
git clone --branch v0.6.2 https://github.com/VCalazans/emissor-nfse
cd emissor-nfse/motor
npm ci --omit=dev
node src/cli.ts status
```

Exige Node.js 22.19 ou mais novo. Registre `motor/src/mcp.ts` como servidor MCP do Claude desktop: em `claude_desktop_config.json`, dentro de `mcpServers`, uma entrada `nfse` com o comando `node` e o caminho completo do arquivo como argumento. No Windows com o Claude instalado como pacote, o arquivo que vale fica em `%LOCALAPPDATA%\Packages\Claude_pzs8sxrjxfjjc\LocalCache\Roaming\Claude\`. Quem usa o app não precisa disso: o botão "Ligar no Claude desktop", nos Ajustes, grava a entrada. O caminho e a senha do certificado ficam em `motor/config-local.json`, que você cria e que nunca entra no repositório.

## Segurança

- A senha do certificado nunca é digitada na conversa: só dentro do app.
- Toda emissão passa por uma prévia, que valida os dados no esquema oficial e testa a assinatura sem enviar nada.
- A Produção exige liberação nos Ajustes e a digitação de EMITIR a cada nota.
- A nota é registrada como pendente antes do envio; se a rede cair, dá para conferir na Receita sem risco de emitir em dobro.

Detalhes em [SECURITY.md](SECURITY.md) e [TERMOS.md](TERMOS.md).

## Limites

- Só Simples Nacional (ME/EPP) e MEI.
- Não emite nota de produto (NF-e).
- As notas recebidas (em que a empresa é tomadora) são apenas contadas.
- Impostos são estimativas; a apuração continua com a contabilidade.
- A Receita muda leiautes por nota técnica. Esta versão usa o leiaute `nt009` (versão 1.02).

## Estrutura

| Pasta | Conteúdo |
| --- | --- |
| `motor/` | Motor em Node.js e TypeScript: emissão, leitura, cancelamento, linha de comando e servidor MCP |
| `app/` | Fonte da página do app e scripts de montagem |
| `dist/` | Arquivos prontos: app, vitrine de demonstração, skill e somas de verificação |
| `skill/` | Skill de instalação e operação para o Claude |
| `docs/` | Arquitetura e integração com a Receita |

## Montar a partir do código

```bash
cd motor && npm ci
cd ../app
node gerar-demo.mjs          # dados fictícios da demonstração
node montar.mjs              # dist/emissor-nfse.html
node montar.mjs --vitrine    # dist/vitrine.html, só demonstração
```

Depois de montar, atualize `dist/SHA256SUMS` e o SHA-256 fixado em `skill/emissor-nfse/SKILL.md`.

## Software de terceiros

[open-nfse](https://www.npmjs.com/package/open-nfse), Model Context Protocol SDK e zod, todos sob licença MIT.

## Licença

MIT. Veja [LICENSE](LICENSE).
