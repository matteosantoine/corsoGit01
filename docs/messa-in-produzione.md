# Messa in produzione: guida passo-passo

Per portare l'app da "funziona con servizi simulati" a "funziona davvero su Azure e sul telefono". Tempo stimato:
**2-3 ore** la prima volta. I comandi sono per **PowerShell su Windows**; **se usi un Mac (o Linux) vedi l'ultima sezione**, con gli stessi passi nel Terminale. Dove un passo si fa nel browser è scritto.

**Cosa serve:** un PC Windows o un Mac · l'account **amministratore** del tenant Microsoft 365 · l'accesso alla sottoscrizione
Azure (ruolo *Proprietario*, oppure *Collaboratore* + *Amministratore accessi utente*) · un telefono Android per la prova.

**Ordine importante:** l'app Entra ID va creata *prima* del deploy (serve il suo ID), ma il suo indirizzo di ritorno
si completa *dopo* (serve l'indirizzo del sito). Per questo alcuni passi si fanno in due tempi.

> **Segreti:** in tutta la guida non c'è nessuna password o chiave da incollare in chat o nel codice.
> Il token di pubblicazione del sito (fase 5) è riservato: non condividerlo e non salvarlo nel repository.

---

## Prima di tutto: il tenant e la sottoscrizione devono coincidere

L'app va registrata nel **tenant di Microsoft 365** dove vive l'account di chi la usa (Outlook, Teams), e la
**sottoscrizione Azure deve stare nello stesso tenant**. Controllo (5 minuti):
1. Portale Azure → profilo in alto a destra → **Cambia directory**: elenca i tenant a cui hai accesso. In ognuno apri **Sottoscrizioni**.
2. Da terminale, dopo `az login`: `az account list --all -o table` (mostra sottoscrizioni e tenant).
3. Su https://entra.microsoft.com → **Utenti**: l'account dell'utente finale compare nel tenant giusto.

| Situazione | Cosa fare |
|---|---|
| Il tenant di Microsoft 365 **ha** una sottoscrizione | Usa quella. Se sei amministratore globale e non la vedi: Entra → **Proprietà** → **Gestione degli accessi per le risorse di Azure = Sì**. |
| Il tenant di Microsoft 365 **non ha** sottoscrizioni | Creane una **a consumo (pay-as-you-go)** in quel tenant: portale → **Sottoscrizioni → Aggiungi**. Costa solo ciò che usa l'app (~1-3 €/mese). Meglio tenerla separata dai server di produzione. |
| Le sottoscrizioni sono in un **altro** tenant | Non usarle per questa app (identità gestita e credenziale federata richiedono lo stesso tenant): crea una sottoscrizione nel tenant giusto come sopra. |

**Creare la sottoscrizione a consumo, passo per passo** (se il tenant non ne ha):
1. Portale Azure con l'**account amministratore** del tenant → **Sottoscrizioni → Aggiungi**; oppure https://azure.microsoft.com/pricing/purchase-options/pay-as-you-go/ → *Paga in base al consumo*, accedendo con lo stesso account.
2. Dati dell'azienda, verifica del telefono, **carta di credito** (Microsoft addebita solo il consumo).
3. Controlla che la sottoscrizione compaia **in quel tenant** con te come **Proprietario**; annota l'**ID sottoscrizione**.
- Con la *prova gratuita* alcuni servizi (Azure OpenAI) possono avere limiti: si passa a pagamento senza costi.
- Il consumo **non ha un tetto automatico**: imposta subito il budget (fase 9).
- Se Microsoft 365 è acquistato tramite un **rivenditore (partner)**, l'iscrizione diretta può non essere disponibile: chiedi a loro un "piano Azure" nel tuo tenant.
- Una politica del tenant può bloccare la creazione a chi non è amministratore.

Nessuna risorsa viene creata finché non esegui la fase 2: sbagliare tenant all'inizio non costa nulla.

---

## Fase 0: preparazione del PC (una volta sola, ~15 min)
```powershell
winget install Git.Git OpenJS.NodeJS.LTS Microsoft.AzureCLI
# riapri PowerShell, poi:
npm install -g azure-functions-core-tools@4
az bicep install

git clone <indirizzo-del-repository> app-registrazione
cd app-registrazione
git checkout claude/orchestratore-agent-setup-hor607
npm ci

$TENANT = "<ID-directory-tenant>"        # Entra ID → Panoramica
$SUB    = "<ID-sottoscrizione>"          # portale Azure → Sottoscrizioni
$RG     = "rg-impegni"
az login --tenant $TENANT
az account set --subscription $SUB
```
Servizi che devono essere registrati nella sottoscrizione (se già li usate per i server di produzione, molti lo sono):
```powershell
"Microsoft.CognitiveServices","Microsoft.DocumentDB","Microsoft.Web","Microsoft.Insights","Microsoft.OperationalInsights","Microsoft.KeyVault","Microsoft.ManagedIdentity","Microsoft.Storage","Microsoft.Authorization" | ForEach-Object { az provider register --namespace $_ }
```
**Verifica:** `node --version` mostra 22 o superiore; `az account show` mostra la sottoscrizione giusta.

## Fase 1: registrare l'app in Entra ID, prima parte (~15 min, amministratore)
Segui `docs/registrazione-entra-id.md`, **passi 1-4**, con queste due precisazioni:
- Nel passo 1 inserisci **solo** `http://localhost:5173` come indirizzo di ritorno. L'indirizzo del sito si aggiunge nella fase 3.
- Nei permessi (passo 3) aggiungi anche **"API usate dalla mia organizzazione → Impegni → `access`"**, così l'app può chiedere il permesso alla propria API.

Annota **ID applicazione (client)** e **ID directory (tenant)**.
**Verifica:** nell'app registrata compaiono lo scope `access` e i 5 permessi Graph.

## Fase 2: verificare il modello AI e creare l'infrastruttura (~20 min)
1. **Il modello è disponibile nella regione?** (se l'elenco è vuoto, cambia `openAiLocation` tra `swedencentral` e `northeurope`)
   ```powershell
   az cognitiveservices model list --location swedencentral --query "[?model.name=='gpt-4o-mini']" -o json
   ```
   Cerca nell'elenco la versione `2024-07-18` e il tipo di distribuzione "Standard". Se non c'è, scrivimelo: cambio modello o versione.
2. **Creare il gruppo di risorse e simulare il deploy:**
   ```powershell
   az group create --name $RG --location westeurope
   Copy-Item infra/parameters.example.json infra/parameters.json
   notepad infra/parameters.json        # sostituisci <CLIENT-ID-DELL-APP-ENTRA> con l'ID applicazione
   az deployment group what-if -g $RG -f infra/main.bicep -p infra/parameters.json
   ```
   Leggi l'elenco: devono comparire solo risorse da **creare** (Static Web App, Functions, Cosmos DB, Speech, OpenAI, Key Vault…).
3. **Creare davvero** e salvare gli indirizzi:
   ```powershell
   $out = az deployment group create -g $RG -f infra/main.bicep -p infra/parameters.json --query properties.outputs -o json | ConvertFrom-Json
   $WEB_URL = $out.webUrl.value;  $API_URL = $out.apiUrl.value
   $WEB_NAME = $out.webName.value; $API_NAME = $out.apiName.value
   $IDENTITY_PRINCIPAL = $out.identityPrincipalId.value
   $WEB_URL; $API_URL
   ```
**Verifica:** i due indirizzi vengono mostrati. **Mandami:** `webUrl`, `apiUrl` e l'esito del what-if se c'è qualcosa di strano.
Se la creazione fallisce, copia il messaggio d'errore: di solito indica la causa (nome già usato, modello non disponibile, quota).

## Fase 3: registrare l'app in Entra ID, seconda parte (~15 min, amministratore)
Nell'app registrata (portale Entra):
1. **Autenticazione → SPA → aggiungi** `https://<webUrl>` (quello della fase 2).
2. **Credenziali federate** (passo 5 della guida Entra ID) con `$IDENTITY_PRINCIPAL` come identificatore soggetto.
3. **Autorizzazioni API → "Concedi il consenso amministratore"** (per i 5 permessi Graph **e** per `access`).
4. **Applicazioni aziendali → Impegni → Proprietà → Assegnazione richiesta = Sì**, poi **Utenti e gruppi** → assegna solo tuo padre e te.
5. Controlla che la **MFA** sia attiva per questi utenti (*Protezione → Autenticazione a più fattori*).

## Fase 4: pubblicare il backend (~10 min)
```powershell
node scripts/package-api.mjs        # compila e prepara apps/api/deploy (deve finire con "Pronto da pubblicare")
cd apps/api/deploy
func azure functionapp publish $API_NAME
cd ../../..
Invoke-RestMethod "$API_URL/api/health"      # deve rispondere:  ok : True
```
Se `func` rifiuta il comando per questo tipo di piano, alternativa (stesso risultato):
```powershell
Compress-Archive -Path apps/api/deploy/* -DestinationPath api.zip -Force
az functionapp deploy --resource-group $RG --name $API_NAME --src-path api.zip --type zip
```
Su Azure Functions "Flex Consumption" il metodo supportato è *One Deploy*; se serve un aggiustamento, il messaggio di
errore lo indica e lo risolviamo insieme. Per vedere le funzioni caricate (devono essere 12, tra cui `purgeNotes`):
```powershell
az functionapp function list -g $RG -n $API_NAME --query "[].name" -o tsv
```

## Fase 5: pubblicare il sito (~10 min)
1. Crea il file `apps/web/.env.production` (non finisce nel repository) con i tuoi valori:
   ```
   VITE_ENTRA_CLIENT_ID=<ID applicazione>
   VITE_ENTRA_TENANT_ID=<ID tenant>
   VITE_API_SCOPE=api://<ID applicazione>/access
   VITE_API_URL=<apiUrl>
   ```
2. Restringi le regole di sicurezza al solo indirizzo del tuo backend (al posto del jolly):
   ```powershell
   $apiHost = ([uri]$API_URL).Host
   (Get-Content apps/web/public/staticwebapp.config.json -Raw) -replace '\*\.azurewebsites\.net', $apiHost | Set-Content apps/web/public/staticwebapp.config.json
   ```
3. Compila e pubblica:
   ```powershell
   npm run build -w apps/web
   $TOKEN = az staticwebapp secrets list --name $WEB_NAME --query "properties.apiKey" -o tsv
   npx @azure/static-web-apps-cli deploy apps/web/dist --deployment-token $TOKEN --env production
   ```
   (Il passo 2 modifica un file del progetto: dimmelo e lo salvo nel repository.)

## Fase 6: controllo automatico (2 min)
```powershell
node scripts/smoke-test.mjs $API_URL $WEB_URL
```
Controlla che il backend e il sito rispondano e siano protetti (accessi senza token rifiutati, file enormi rifiutati,
altri siti esclusi, intestazioni di sicurezza, microfono, app installabile). **Deve finire con "Tutto in ordine"**.
**Mandami l'esito completo**, anche se ci sono avvisi.

## Fase 7: prove con i servizi veri (~1 ora)
Fai queste prove **tu** per prime, con un account di prova. Segna cosa non va.

| # | Prova | Come | Atteso |
|---|---|---|---|
| 1 | Accesso | apri `<webUrl>` in Edge, "Accedi" | login Microsoft con MFA, poi la schermata *Registra* |
| 2 | Vocale vero | "Domani alle dieci riunione con [una tua seconda email] su Teams" | testo corretto; impegno con data e ora giuste |
| 3 | Domande | un vocale senza ora ("Giovedì pranzo con …") | chiede ora e invitati |
| 4 | Contatti | un nome che hai nei contatti Outlook | lo propone con la sua email |
| 5 | Creazione | conferma e "Fine" | l'evento compare in Outlook, **l'invito arriva** alla seconda email, c'è il link Teams |
| 6 | Promemoria | "Ricordami di pagare la bolletta venerdì" | compare in Microsoft To Do |
| 7 | Invito esterno | invita un indirizzo Gmail | arriva un invito calendario normale |
| 8 | Oggi / Note | schede Oggi e Note | impegni e note visibili, ricerca ok |
| 9 | Eliminazione | elimina una nota; cambia la conservazione | la nota sparisce; il calendario resta com'è |
| 10 | Senza rete | modalità aereo → registra → riattiva la rete | "In attesa di invio", poi parte da sola |
| 11 | **Qualità dell'AI** | vedi sotto | quasi tutti i casi superati |

**Qualità dell'AI (prova 11):** per dare a te il permesso di lanciare il test dal tuo PC (la propagazione richiede qualche minuto):
```powershell
$oai = az cognitiveservices account list -g $RG --query "[?kind=='OpenAI'].id | [0]" -o tsv
az role assignment create --assignee "<la-tua-email-aziendale>" --role "Cognitive Services OpenAI User" --scope $oai
$env:OPENAI_ENDPOINT   = az cognitiveservices account list -g $RG --query "[?kind=='OpenAI'].properties.endpoint | [0]" -o tsv
$env:OPENAI_DEPLOYMENT = "estrazione"
npm run eval -w apps/api
```
Esegue 9 frasi italiane (date relative, più impegni, tentativo di "ignora le istruzioni") e dice cosa non coincide.
**Mandami l'esito**: è qui che si decide se il prompt va ritoccato.

## Fase 8: installazione sul telefono e sul PC
- **Android (Chrome):** apri `<webUrl>` → menu ⋮ → **Installa app** (o "Aggiungi a schermata Home"). Consenti il microfono alla prima registrazione.
- **Windows (Edge):** apri `<webUrl>` → icona **"Installa app"** nella barra dell'indirizzo → Installa.
- Ripeti le prove 1, 2 e 10 sull'app **installata**.

## Fase 9: sicurezza e costi prima di darla a tuo padre
- [ ] **Budget Azure:** portale → *Cost Management → Budget* → 5 €/mese, avviso all'80% via email.
- [ ] Solo tuo padre e tu assegnati all'app (fase 3, punto 4); MFA attiva.
- [ ] Il responsabile privacy ha letto `docs/ai-act-privacy.md`; deciso sul "monitoraggio abusi modificato" (`docs/privacy-dati.md`).
- [ ] Controllo dei registri: portale → Application Insights → *Registri*: nessun testo di note né email.
- [ ] Attivati Dependabot e `npm audit` automatico sul repository.
- [ ] Spiega a tuo padre in 3 frasi: cosa fa l'AI, che può sbagliare (controlla sempre prima di confermare), di non dettare dati sensibili.

---

## Cosa mandarmi dopo ogni fase
| Dopo la fase | Mandami |
|---|---|
| 1 | ID applicazione e ID tenant (non sono segreti) |
| 2 | `webUrl`, `apiUrl`, esito del what-if / eventuale errore |
| 4 | risposta di `/api/health` e l'elenco delle funzioni |
| 6 | l'esito completo del controllo automatico |
| 7 | cosa non ha funzionato nelle prove 1-10 e l'esito di `npm run eval` |

**Non mandarmi mai** password, chiavi, token di pubblicazione o il contenuto di `parameters.json` con valori riservati.

## Se qualcosa non funziona
| Sintomo | Causa probabile | Rimedio |
|---|---|---|
| `AADSTS50011` all'accesso | indirizzo di ritorno non registrato | fase 3, punto 1: l'indirizzo deve coincidere esattamente (SPA) |
| `AADSTS65001` | manca il consenso amministratore | fase 3, punto 3 |
| `AADSTS50105` | utente non assegnato all'app | fase 3, punto 4 |
| Accesso ok ma l'app dice "Accesso scaduto" | scope o destinatario del token non coincidono | controlla `VITE_API_SCOPE`, l'URI `api://<ID>` e `requestedAccessTokenVersion = 2` |
| Errore CORS nella console del browser | il sito non coincide con quello ammesso dal backend | l'indirizzo del sito deve essere quello di `webUrl` |
| Pagina bianca | una regola di sicurezza (CSP) blocca il backend | `connect-src` deve contenere l'host esatto del backend (fase 5, punto 2) |
| "L'app non ha il permesso…" (calendario) | consenso Graph mancante o credenziale federata errata | fase 3, punti 2-3 (emittente, soggetto, pubblico `api://AzureADTokenExchange`) |
| Trascrizione fallisce | ruolo sull'account Speech non ancora attivo, o regione | attendi 5-10 min; controlla `SPEECH_ENDPOINT` nelle impostazioni |
| L'AI non risponde / 404 | nome o regione del modello | la distribuzione si chiama `estrazione`; ripeti fase 2, punto 1 |
| 403 dal database | ruolo Cosmos non ancora propagato | attendi qualche minuto |
| Nessuna funzione elencata | cartella pubblicata sbagliata | ripeti la fase 4 da `apps/api/deploy` |
| Microfono non parte | permesso del browser negato | impostazioni del sito → microfono → consenti |

## Tornare indietro / ricominciare
- **Rimuovere tutto:** `az group delete -n $RG` (cancella anche i dati: usalo solo per ricominciare).
- ⚠️ Il Key Vault ha la protezione dalla cancellazione: il suo nome resta riservato per un po' dopo la rimozione. Per ricreare l'infrastruttura **cambia `baseName`** in `parameters.json`.
- Un nuovo deploy del sito o del backend sostituisce quello precedente: si può ripetere senza problemi.

---

## Se usi un Mac (o Linux): gli stessi passi nel Terminale (zsh)

Cosa **non cambia**: tutti i comandi `az`, `npm`, `node`, `func`, `npx`; le fasi 1 e 3 (si fanno nel browser); le prove della fase 7 (tranne l'installazione su Windows).
Cosa cambia: come si installano gli strumenti, come si salvano i valori in variabili e 4-5 comandi dei file.

**Fase 0: preparazione**
```bash
# Installa Homebrew se non c'è: https://brew.sh
brew install git node azure-cli
brew tap azure/functions && brew install azure-functions-core-tools@4
az bicep install

git clone <indirizzo-del-repository> app-registrazione
cd app-registrazione
git checkout claude/orchestratore-agent-setup-hor607
npm ci

TENANT="<ID-directory-tenant>"
SUB="<ID-sottoscrizione>"
RG="rg-impegni"
az login --tenant "$TENANT"
az account set --subscription "$SUB"

for p in Microsoft.CognitiveServices Microsoft.DocumentDB Microsoft.Web Microsoft.Insights Microsoft.OperationalInsights Microsoft.KeyVault Microsoft.ManagedIdentity Microsoft.Storage Microsoft.Authorization; do az provider register --namespace $p; done
```
> Le variabili (`RG`, `API_URL`…) vivono solo nella finestra del Terminale: se la chiudi, riscrivile.

**Fase 2: infrastruttura**
```bash
az cognitiveservices model list --location swedencentral --query "[?model.name=='gpt-4o-mini']" -o json

az group create --name "$RG" --location westeurope
cp infra/parameters.example.json infra/parameters.json
open -e infra/parameters.json          # sostituisci <CLIENT-ID-DELL-APP-ENTRA>; salva e chiudi
az deployment group what-if -g "$RG" -f infra/main.bicep -p infra/parameters.json

az deployment group create -g "$RG" -f infra/main.bicep -p infra/parameters.json
WEB_URL=$(az deployment group show -g "$RG" -n main --query properties.outputs.webUrl.value -o tsv)
API_URL=$(az deployment group show -g "$RG" -n main --query properties.outputs.apiUrl.value -o tsv)
WEB_NAME=$(az deployment group show -g "$RG" -n main --query properties.outputs.webName.value -o tsv)
API_NAME=$(az deployment group show -g "$RG" -n main --query properties.outputs.apiName.value -o tsv)
IDENTITY_PRINCIPAL=$(az deployment group show -g "$RG" -n main --query properties.outputs.identityPrincipalId.value -o tsv)
echo "$WEB_URL"; echo "$API_URL"
```

**Fase 4: backend**
```bash
node scripts/package-api.mjs
(cd apps/api/deploy && func azure functionapp publish "$API_NAME")
curl "$API_URL/api/health"               # deve rispondere {"ok":true}
```
Alternativa se `func` rifiuta il comando:
```bash
(cd apps/api/deploy && zip -qr ../../../api.zip .)
az functionapp deploy --resource-group "$RG" --name "$API_NAME" --src-path api.zip --type zip
az functionapp function list -g "$RG" -n "$API_NAME" --query "[].name" -o tsv
```

**Fase 5: sito**
```bash
cat > apps/web/.env.production <<EOF
VITE_ENTRA_CLIENT_ID=<ID applicazione>
VITE_ENTRA_TENANT_ID=<ID tenant>
VITE_API_SCOPE=api://<ID applicazione>/access
VITE_API_URL=$API_URL
EOF

API_HOST=${API_URL#https://}
sed -i '' "s#\*\.azurewebsites\.net#$API_HOST#" apps/web/public/staticwebapp.config.json    # su Linux: sed -i senza ''

npm run build -w apps/web
TOKEN=$(az staticwebapp secrets list --name "$WEB_NAME" --query "properties.apiKey" -o tsv)
npx @azure/static-web-apps-cli deploy apps/web/dist --deployment-token "$TOKEN" --env production
```

**Fase 6: controllo automatico**
```bash
node scripts/smoke-test.mjs "$API_URL" "$WEB_URL"
```

**Fase 7: qualità dell'AI**
```bash
oai=$(az cognitiveservices account list -g "$RG" --query "[?kind=='OpenAI'].id | [0]" -o tsv)
az role assignment create --assignee "<la-tua-email-aziendale>" --role "Cognitive Services OpenAI User" --scope "$oai"
export OPENAI_ENDPOINT=$(az cognitiveservices account list -g "$RG" --query "[?kind=='OpenAI'].properties.endpoint | [0]" -o tsv)
export OPENAI_DEPLOYMENT="estrazione"
npm run eval -w apps/api
```

**Fase 8: installazione sull'app**
- **Android:** uguale (Chrome → Installa app).
- **Windows:** serve un PC Windows con Edge, anche solo quello di tuo padre al momento della consegna. Dal Mac puoi provare l'installazione con Chrome o Edge per Mac ("Installa app"), che si comporta in modo molto simile, ma non è identica.
