# 🌙 Bianca Agent — WhatsApp Business + Claude Fable 5

Agente de IA que responde como a Bianca sobre autonomia do sono de bebês, direto no WhatsApp Business, usando a **Cloud API oficial da Meta** (sem QR Code, sem Evolution API).

## Como funciona
Mensagem no WhatsApp → Webhook (este servidor no Railway) → Claude Fable 5 responde como Bianca → resposta volta pro WhatsApp.

Se o Fable 5 recusar algo (classificador), o sistema cai automaticamente pro Opus 4.8. Ninguém fica sem resposta.

## PASSO A PASSO (30–40 min)

### 1. WhatsApp Business Cloud API (Meta)
1. Acesse developers.facebook.com → Criar app → tipo **Empresa** → adicionar produto **WhatsApp**
2. Em **WhatsApp > Configuração da API**, anote o **Phone Number ID**
3. Adicione/verifique o número do WhatsApp Business da Bianca
4. Gere um **token permanente**: Meta Business Suite → Configurações → Usuários do sistema → criar usuário → gerar token com permissões `whatsapp_business_messaging` e `whatsapp_business_management`

### 2. Deploy no Railway
1. Suba esta pasta num repositório GitHub
2. Railway → New Project → Deploy from GitHub
3. Em **Variables**, preencha tudo do `.env.example`
4. Copie a URL pública gerada (ex: `https://bianca-agent.up.railway.app`)

### 3. Conectar o Webhook
1. No painel Meta → WhatsApp → **Configuração** → Webhook → Editar
2. URL de callback: `https://SUA-URL.up.railway.app/webhook`
3. Token de verificação: o mesmo `VERIFY_TOKEN` que você colocou no Railway
4. Assine o campo **messages**

### 4. Alimentar o cérebro
- Cole o conteúdo do ebook nos arquivos `.md` dentro de `/knowledge`
- Commit + push → Railway faz redeploy automático

### 5. Testar
Mande uma mensagem pro número da Bianca. Pronto. 🎉

## Memória persistente (Supabase — opcional, recomendado)
Sem isso funciona igual, só que a memória zera a cada redeploy. Pra ativar:

1. No Supabase, rode este SQL (SQL Editor):
```sql
create table if not exists conversations (
  phone text primary key,
  history jsonb not null default '[]',
  updated_at timestamptz default now()
);
```
2. No Railway, preencha `SUPABASE_URL` e `SUPABASE_SERVICE_KEY` (Settings → API → service_role)
3. Pronto — o servidor detecta sozinho e passa a salvar lá.

## O que já vem resolvido no código
- **Deduplicação**: a Meta reenvia webhooks; o bot ignora mensagens repetidas
- **Fallback automático**: se o Fable 5 recusar (classificador), cai pro Opus 4.8
- **Áudio/imagem**: responde pedindo texto em vez de deixar no vácuo
- **Mensagens longas**: quebra automática no limite de 4096 chars do WhatsApp

## Ajustes
- **Tom/regras da Bianca**: edite `persona.js`
- **Modelo**: `MODEL` em `server.js` (claude-fable-5)
- **Conteúdo**: cole o ebook nos `.md` da pasta `/knowledge`
