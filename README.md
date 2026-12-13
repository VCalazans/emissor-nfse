# Emissor NFS-e aberto

App para emitir NFS-e pelo padrão nacional (API da Sefin Nacional) a partir do seu computador, com o seu certificado A1, usando o Claude como tela e como assistente.

Não é um produto oficial da Receita Federal, do Emissor Nacional nem da Anthropic.

## O que ele faz

- Emite nota de serviço em três passos: para quem, o quê e quanto, conferir e emitir.
- Lê na Receita as notas que você já emitiu e aprende seus clientes recorrentes, serviços e valores.
- Mostra o que falta emitir no mês e avisa quando já existe nota para o mesmo tomador.
- Permite emitir e consultar pela conversa com o Claude, sempre com prévia e confirmação.
- Estima faturamento, DAS e prazos do mês (Simples Nacional, Anexo III).

O certificado, a senha e as notas ficam só no seu computador. O app fala apenas com os servidores oficiais da NFS-e Nacional.

## Estado desta versão

Versão 0.5.3, inicial. Foi testada com um ambiente simulado e com uma ponte que imita o app de desktop: instalação do zero, emissão simulada, leitura com falhas de conexão e empresa em branco.

Ainda falta validação ampla contra a Receita. Antes de emitir nota real, cada pessoa deve emitir uma nota na Produção Restrita, que não tem valor fiscal. A Produção vem bloqueada por isso.

## Como instalar

Você precisa de:

- app Claude para desktop (Windows ou Mac);
- Node.js com npm, em qualquer versão recente;
- certificado A1 da empresa (.pfx ou .p12) e a senha;
- CNPJ em município que emite pelo Emissor Nacional.

### Pela skill (recomendado)

1. Baixe `dist/emissor-nfse.skill` e adicione ao seu Claude.
2. No app Claude para desktop, peça: **"instale o emissor de NFS-e"**.
3. O Claude baixa a versão fixada, confere a integridade do arquivo, cria o app na sua conta e conduz a configuração.

O app pede acesso total ao computador para ler o certificado e rodar o motor. Quem concede é você, no seu Claude.

### Manual

1. Baixe `dist/emissor-nfse.html` da versão desejada e confira com `dist/SHA256SUMS`.
2. Peça ao seu Claude para publicar esse arquivo como um artefato seu, sem alterar o conteúdo, e declarar a capacidade `desktop`.
3. Abra o artefato no Claude desktop, instale como app, conceda a permissão e instale o motor pela tela.

### Só a conversa, sem o app

Para quem prefere terminal:

```bash
git clone --branch v0.5.3 https://github.com/VCalazans/emissor-nfse
cd emissor-nfse/motor
npm ci --omit=dev
node src/cli.ts status
```

Exige Node.js 22.19 ou mais novo. Registre `motor/src/mcp.ts` como servidor MCP do Claude desktop (comando `node`, argumento com o caminho completo do arquivo). O caminho e a senha do certificado ficam em `motor/config-local.json`, que você cria e que nunca entra no repositório.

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
