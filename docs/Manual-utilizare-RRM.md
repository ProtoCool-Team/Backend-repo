# Manual de utilizare – RRM (Research Resource Manager)

Acest manual este destinat celor trei categorii de utilizatori ai aplicației **RRM (Research Resource Manager)**:
1. **Inginerul de sistem al beneficiarului** – instalare, configurare, verificare și crearea primului administrator;
2. **Cercetătorii și studenții** (`RESEARCHER`) – căutare resurse, rezervări, calendar și echipe;
3. **Administratorii** (`ADMINISTRATOR` – cadre didactice, responsabili de laborator) – gestionare resurse, indisponibilitate, aprobări și roluri.

---

## 1. Despre aplicație și roluri

**RRM (Research Resource Manager)** este o aplicație web pentru rezervarea resurselor de cercetare din universitate (roboți, aparate de măsură, clustere/stații de calcul și săli de laborator), cu prevenirea automată a suprapunerilor în baza de date.

Aplicația folosește două roluri (constrângerea `users_role_check` din baza de date):
- **`RESEARCHER` („Student / cercetător”)**: caută resurse în catalog, creează rezervări, își urmărește cererile, anulează sau prelungește rezervări și vizualizează calendarul personal.
- **`ADMINISTRATOR` („Cadru didactic / administrator”)**: are acces la meniul **Administrare** (gestionare resurse, perioade de indisponibilitate, aprobare/respingere cereri și administrare roluri). Administratorii **nu pot face rezervări** (trigger-ul `trg_reservations_researcher` din baza de date blochează operația cu mesajul `Doar utilizatorii cu rolul de cercetător pot face rezervări`).

Rolul este citit din baza de date la fiecare cerere către server, astfel încât o modificare de rol se aplică imediat, fără a fi necesară o nouă autentificare.

---

## 2. Cerințe de sistem

Pe baza fișierelor de configurare și a codului sursă din `Backend-repo` și `Frontend-repo`:

- **Sistem de operare pentru instalare**: Windows (comenzile din acest manual sunt pentru **Windows PowerShell**).
- **Node.js**: versiunea **18 sau mai nouă** (cu `npm`).
- **PostgreSQL**: versiunea **17** (cu utilitarele CLI `createdb` și `psql`, sau `pgAdmin`), cu extensiile `btree_gist` și `pgcrypto` (activate automat de `db/schema.sql`).
- **Porturi utilizate implicit**:
  - `5432` – PostgreSQL;
  - `8000` – Backend API (`/api/v1`);
  - `5173` – Frontend (serverul de dezvoltare Vite);
  - `587` (sau `465` cu TLS/SSL) – Server SMTP (opțional, pentru trimiterea emailurilor de resetare a parolei).
- **Browser web**: aplicația rulează în browser (React 18 + Vite 5). *Notă: sursele nu specifică o listă de browsere suportate sau o versiune minimă de browser.*

---

## 3. Instalare pas cu pas pe Windows (PowerShell)

> [!IMPORTANT]
> Pe un server de producție nu se folosesc fișiere de backup cu date de test și nu se activează modul demonstrativ (`ALLOW_DEMO_AUTH=false`, `VITE_USE_MOCK=false`).

### 3.1. Baza de date PostgreSQL (`rrm_db`)

Dacă PowerShell nu recunoaște comanda `psql`, adăugați întâi folderul PostgreSQL, în aceeași fereastră:

```powershell
$env:Path += ";C:\Program Files\PostgreSQL\17\bin"
```

1. Deschideți **PowerShell** în directorul `Backend-repo` și creați baza de date curată, apoi importați structura din `db/schema.sql`:

```powershell
createdb -U postgres rrm_db
psql -U postgres -d rrm_db -f db/schema.sql
```

2. **Rularea migrărilor**: **Da, este necesară** chiar și pe o instalare nouă. Fișierul `db/schema.sql` nu include tabelul `password_reset_tokens` folosit pentru funcționalitatea „Ai uitat parola?”. Rulați o singură dată:

```powershell
psql -U postgres -d rrm_db -f db/migrations/001_password_reset_tokens.sql
```

3. **Date inițiale necesare (locații)** – pentru testare săriți acest pas și folosiți datele demo de la [3.6](#36-date-demo-pentru-testare):
   `db/schema.sql` nu inserează nicio locație în tabelul `locations`. Deoarece fiecare resursă necesită o locație obligatorie (`location_id NOT NULL`), adăugați în `locations` clădirile și sălile reale ale instituției înainte ca administratorii să adauge resurse. Exemplu în `psql`:

```powershell
psql -U postgres -d rrm_db -c "INSERT INTO public.locations (building, room, floor) VALUES ('Corp C', 'C102', 1);"
```

*(Înlocuiți valorile cu clădirile, sălile și etajele reale ale beneficiarului.)*

---

### 3.2. Configurarea și pornirea Backend-ului

1. Din directorul `Backend-repo`, instalați dependențele și creați fișierul `.env` pornind de la `.env.example`:

```powershell
npm install
Copy-Item .env.example .env
```

2. Editați fișierul `Backend-repo\.env`. Mai jos este explicația fiecărei variabile (conform `.env.example` și codului sursă):

| Variabilă | Valoare implicită / Exemplu | Explicație din cod |
| --- | --- | --- |
| `PORT` | `8000` | Portul pe care ascultă serverul Express (`src/server.js`). |
| `DATABASE_URL` | `postgresql://postgres:<parola>@localhost:5432/rrm_db` | Șirul de conexiune la PostgreSQL (`src/db.js`). Înlocuiți `<parola>` cu parola utilizatorului `postgres`. |
| `CORS_ORIGIN` | `http://localhost:5173` | Adresa (sau adresele separate prin virgulă) de la care browserul are voie să apeleze API-ul (`src/server.js`). În producție, puneți URL-ul real al frontend-ului. |
| `ALLOW_DEMO_AUTH` | `false` | Trebuie să fie `false` pe orice server real. Doar `true` permite cereri fără token JWT folosind antetul `X-User-Id` sau `DEMO_USER_ID` (`src/current-user.js`). |
| `DEMO_USER_ID` | *(gol sau UUID)* | Folosit doar dacă `ALLOW_DEMO_AUTH=true`. Ignorat când autentificarea cu token este activă. |
| `JWT_SECRET` | *(text lung și aleatoriu)* | **Obligatoriu.** Cheia secretă pentru semnarea token-urilor JWT (`src/auth-token.js`). Fără ea, backend-ul refuză să pornească (`Lipsește JWT_SECRET din .env (vezi .env.example).`). |
| `JWT_EXPIRES_IN` | `8h` | Durata de valabilitate a unui token de autentificare (ex. `8h`, `1d`). |
| `ALLOWED_EMAIL_DOMAINS` | `usv.ro` | Domeniile de email acceptate la „Creează cont”, separate prin virgulă; include automat subdomeniile (ex. `student.usv.ro`). Dacă variabila lipsește din `.env`, se aplică implicit `usv.ro`. O valoare goală (`ALLOWED_EMAIL_DOMAINS=`) permite orice domeniu (`src/auth.routes.js`). |
| `FRONTEND_URL` | `http://localhost:5173` | Adresa de bază a frontend-ului, folosită la construirea linkului de resetare a parolei (`#reset-password?token=...`) în `src/password-reset.routes.js`. |
| `SMTP_HOST` | *(gol sau adresa SMTP)* | Adresa serverului SMTP pentru trimiterea emailurilor („Ai uitat parola?”). Dacă lipsește, emailurile **nu** se trimit, iar conținutul și linkul apar în terminalul backend-ului (`src/mailer.js`). |
| `SMTP_PORT` | `587` | Portul serverului SMTP (`465` activează automat `secure: true`, altfel `false`). |
| `SMTP_USER` | *(gol sau utilizator SMTP)* | Utilizatorul pentru autentificare SMTP (opțional dacă serverul nu cere autentificare). |
| `SMTP_PASS` | *(gol sau parolă SMTP)* | Parola pentru autentificare SMTP. |
| `MAIL_FROM` | `RRM <no-reply@usv.ro>` | Adresa expeditorului afișată în emailurile trimise (`src/mailer.js`). |

3. Porniți serverul backend:

```powershell
# Pornire normală (producție):
npm start

# Sau pornire în modul dezvoltare (repornire automată la modificări):
npm run dev
```

Terminalul va afișa: `RRM backend rulează pe http://localhost:8000/api/v1`.

---

### 3.3. Configurarea, rularea și build-ul Frontend-ului

1. Deschideți un alt terminal **PowerShell** în directorul `Frontend-repo`, instalați pachetele și copiați `.env.example`:

```powershell
npm install
Copy-Item .env.example .env
```

2. Verificați și configurați variabilele din `Frontend-repo\.env`:

| Variabilă | Valoare recomandată | Explicație |
| --- | --- | --- |
| `VITE_API_URL` | `http://localhost:8000/api/v1` | Adresa completă a backend-ului, incluzând prefixul `/api/v1` (`src/api/resources.js`). |
| `VITE_USE_MOCK` | `false` | Trebuie să fie `false` pentru conectarea la backend-ul real. (`true` folosește date locale simulate în browser.) |
| `VITE_USER_ID` | *(gol)* | Lăsați gol. Folosit doar la teste cu `ALLOW_DEMO_AUTH=true`. |

> [!NOTE]
> După orice modificare a fișierului `.env` din `Frontend-repo`, opriți serverul (`Ctrl+C`) și reporniți-l.

3. **Pornire în mod dezvoltare**:

```powershell
npm run dev
```

Aplicația va fi disponibilă la `http://localhost:5173`.

4. **Build pentru producție**:

```powershell
npm run build
```

Comanda `vite build` generează fișierele statice optimizate în folderul `Frontend-repo\dist`. Acestea pot fi servite printr-un server web (ex. Nginx, IIS) sau previzualizate local cu `npm run preview`. Asigurați-vă că `CORS_ORIGIN` și `FRONTEND_URL` din `Backend-repo\.env` conțin adresa exactă la care va fi accesat frontend-ul.

---

### 3.4. Verificarea instalării (`/api/v1/health`)

Verificați dacă backend-ul comunică cu PostgreSQL apelând ruta de sănătate în PowerShell:

```powershell
Invoke-RestMethod -Uri "http://localhost:8000/api/v1/health"
```

Răspunsul așteptat este:

```text
status
------
ok
```

*(Sau în format JSON brut în browser: `{"status":"ok"}`.)*

---

### 3.5. Crearea primului administrator

Pentru testare puteți folosi contul demo de la [3.6](#36-date-demo-pentru-testare), fără pașii de mai jos.

Toate conturile create din interfața web primesc automat rolul `RESEARCHER`. Primul administrator se creează în doi pași:

1. **Creați contul din aplicație**: deschideți frontend-ul (`http://localhost:5173`), apăsați **Creează cont** și înregistrați persoana care va fi administrator (cu o adresă de email acceptată de `ALLOWED_EMAIL_DOMAINS`).
2. **Promovați contul prin SQL**:
   În `db/schema.sql`, utilizatorii sunt stocați în tabelul `public.users`, iar rolul este în coloana `role` (valori permise de constrângerea `users_role_check`: `'RESEARCHER'` și `'ADMINISTRATOR'`). Tabelul `users` nu are triggere care să blocheze promovarea (triggerele `trg_decisions_administrator` și `trg_reservations_researcher` sunt pe `approval_decisions`, respectiv `reservations`).

   Rulați în PowerShell (înlocuind `<email_administrator>` cu adresa exactă):

```powershell
psql -U postgres -d rrm_db -c "UPDATE public.users SET role = 'ADMINISTRATOR' WHERE LOWER(email) = LOWER('<email_administrator>');"
```

   Verificați că actualizarea a reușit (`UPDATE 1`). La reîncărcarea paginii sau la revenirea în fereastra browserului, utilizatorul va vedea fila **Administrare** în bara de sus.

   *(Notă: dacă utilizatorul respectiv apucase să creeze rezervări cât timp avea rolul `RESEARCHER`, după promovarea la `ADMINISTRATOR` nu va mai putea crea rezervări noi din cauza trigger-ului `trg_reservations_researcher`.)*

---

### 3.6. Date demo pentru testare

Fișierul `db/date-demo.sql` pregătește aplicația pentru testare: două conturi, trei locații și cinci resurse cu programul lor. **Nu îl folosiți pe un server real.**

1. După pașii 3.1 (punctele 1 și 2), rulați în `Backend-repo`, cu o parolă aleasă de voi (minimum 8 caractere, cu litere și cifre):

```powershell
psql -U postgres -d rrm_db -v parola=PAROLA_ALEASA -f db/date-demo.sql
```

   La final apare `Datele demo sunt gata.` Dacă `psql` cere o parolă, aceea este parola PostgreSQL, nu cea aleasă pentru conturi.

2. Autentificați-vă cu parola aleasă:

| Cont | Rol | Ce puteți testa |
| --- | --- | --- |
| `student.demo@student.usv.ro` | Student / cercetător | catalog, rezervări, calendar, notificări |
| `admin.demo@usv.ro` | Cadru didactic / administrator | resurse, indisponibilitate, aprobări, roluri |

3. Scenariu de probă:
   1. Cu contul de student, rezervați **Laborator Robotică**: rezervarea este aprobată imediat.
   2. Rezervați **Osciloscop Keysight**: cererea rămâne **În așteptare**.
   3. Cu contul de administrator, deschideți **Administrare → Cereri de aprobare** și apăsați **Aprobă**.
   4. Reveniți la contul de student: clopoțelul arată notificarea cu decizia.
   5. Ca administrator, marcați osciloscopul **Defect** în ziua rezervării: rezervarea se anulează, iar studentul este anunțat.

Pentru a folosi ambele conturi în același timp, deschideți al doilea cont într-o fereastră privată (InPrivate / Incognito).

---

## 4. Ghid comun (toți utilizatorii)

### 4.1. Crearea contului (`Creează cont`)
1. Pe pagina de autentificare, apăsați linkul **Creează cont**.
2. Completați câmpurile:
   - **Nume complet** (minim 3 caractere);
   - **Email universitar** (trebuie să aparțină domeniului configurat pe server, ex. `@usv.ro` sau subdomeniilor acestuia);
   - **Departament (opțional)**;
   - **Parolă** (minim 8 caractere, trebuie să conțină atât litere, cât și cifre);
   - **Confirmă parola**.
3. Apăsați **Creează cont**. Contul nou primește rolul **Student / cercetător** (`RESEARCHER`) și sunteți autentificat automat.

### 4.2. Autentificarea (`Autentificare`)
1. Introduceți **Email universitar** și **Parolă** (puteți folosi butonul **Arată** / **Ascunde** din câmpul parolei).
2. Opțional, bifați **Ține-mă minte** (sesiunea rămâne salvată în `localStorage` și după închiderea browserului; nebifată, sesiunea este păstrată doar în `sessionStorage`, până la închiderea tab-ului/browserului).
3. Apăsați **Autentificare**.

> [!NOTE]
> Butonul **Continuă cu contul universității (SSO)** nu este încă integrat cu un furnizor de identitate extern; apăsarea lui afișează mesajul `Autentificarea prin SSO va fi disponibil în curând.`.

![Pagina de Autentificare cu formularul de login și panoul ilustrativ „Disponibilitate azi”](imagini/01-autentificare.png)

*Pagina de Autentificare cu formularul de login și panoul ilustrativ „Disponibilitate azi”*

### 4.3. Resetarea parolei (`Ai uitat parola?`)
1. Pe pagina de autentificare, apăsați **Ai uitat parola?**.
2. Introduceți **Email universitar** și apăsați **Trimite linkul**. Aplicația va afișa mesajul de confirmare (același indiferent dacă adresa există sau nu în sistem).
   - *Dacă serverul SMTP nu este configurat (`SMTP_HOST` gol), linkul de resetare va fi afișat în terminalul în care rulează backend-ul.*
3. Deschideți linkul primit (`#reset-password?token=...`). Linkul este valabil **30 de minute**, o singură dată (se poate solicita cel mult un link pe minut per cont).
4. În formularul **Parolă nouă**, completați **Parola nouă** și **Confirmă parola**, apoi apăsați **Salvează parola**.

### 4.4. Notificări
- În bara de sus, pictograma clopoțel afișează numărul de notificări necitite (maxim `9+`).
- La click pe clopoțel se afișează ultimele **10** notificări. Click pe o notificare necitită o marchează ca citită; butonul **Marchează toate ca citite** le marchează pe toate cele afișate.
- Aceleași notificări apar și în panoul **Notificări** din dreapta paginii **Rezervările mele** (ultimele 4, cu buton **Vezi ultimele N** / **Arată mai puține** și **Marchează citite**).
- Lista se reîncarcă automat la fiecare minut și la revenirea în fereastra browserului.

### 4.5. Deconectare
1. Faceți click pe avatarul cu inițialele dumneavoastră din colțul din dreapta sus al barei de navigare.
2. În meniul deschis (unde sunt afișate numele, emailul și rolul), apăsați **Deconectare**.
   *(Dacă ați folosit **Ține-mă minte**, deconectarea într-un tab va deconecta automat și celelalte tab-uri deschise.)*

---

## 5. Ghid cercetător (`RESEARCHER`)

### 5.1. Catalog și filtre (`Catalog`)
Pagina **Catalog** afișează resursele (9 pe pagină) cu locația, categoria, starea și indicația de aprobare (**Necesită aprobare**).

- **Căutare**: folosiți câmpul **Caută resurse…** din bara de sus sau **Caută după denumire (ex. NAO, osciloscop, C204)…** (caută în denumire, descriere, sală și clădire).
- **Sortare**: **Sortare: disponibilitate** sau **Sortare: denumire (A–Z)**.
- **Chip-uri rapide de categorie**: **Toate**, **Roboți**, **Aparate de măsură**, **Calcul**, **Săli**.
- **Panoul „Filtre”** (în stânga, cu buton **Resetează**):
  - **Categorie**: `Roboți`, `Aparate de măsură`, `Calcul (cluster, stații)`, `Săli de laborator`;
  - **Stare**: `Liber acum`, `Ocupat`, `Indisponibil (defect / revizie)`;
  - **Clădire**: `Toate clădirile` sau o clădire specifică;
  - **Aprobare**: comutatorul **Doar fără aprobare manuală**.

> [!NOTE]
> În modul conectat la backend-ul real, cardurile din **Catalog** nu încarcă încă rezervările zilnice pe bara `08–20`, astfel că resursele active apar ca **Liber** / **Liber acum** dacă nu au o perioadă activă de indisponibilitate. Ocuparea reală se vede în calendarul paginii **Rezervare**.

![Pagina „Catalog resurse” cu panoul de filtre în stânga și cardurile resurselor](imagini/02-catalog.png)

*Pagina „Catalog resurse” cu panoul de filtre în stânga și cardurile resurselor*

### 5.2. Crearea unei rezervări (`Rezervă`)
1. Apăsați **Rezervă** pe cardul unei resurse disponibile (butonul este dezactivat dacă resursa este **Scos din uz**).
2. Pe pagina de rezervare se afișează:
   - Antetul resursei cu eventualele perioade de indisponibilitate viitoare (`Indisponibil:`);
   - **Regulile resursei**: durata maximă consecutivă (`Maximum X ore consecutive / zi`), fereastra de avans (`Rezervare cu cel mult X zile în avans`) și termenul de anulare (`Anulare cu cel puțin X oră înainte`);
   - **Calendarul săptămânal** (5 zile lucrătoare, orele `08:00`–`20:00`, cu butoane **Azi**, săptămâna anterioară și săptămâna următoare). Sâmbăta și duminica laboratorul este închis, iar zilele blocate prin perioade de indisponibilitate nu pot fi selectate.
3. Faceți click pe o celulă verde (**Liber**) sau folosiți panoul **Rezervare nouă** din dreapta:
   - **Interval**: alegeți **Data**, **De la** și **Până la**;
   - **Scop (opțional)**: completați **Titlul lucrării / proiectului** (maxim 120 de caractere în formular);
   - **Confirmare**: verificați sumarul. Dacă resursa are **Necesită aprobare**, rezervarea va intra cu statusul **În așteptare** (`PENDING`); altfel va fi **Aprobată** (`APPROVED`) direct.
4. Apăsați **Confirmă rezervarea** (sau **Renunță** pentru a reveni la catalog).
5. După salvare apare fereastra **Cerere trimisă** sau **Rezervare confirmată**, cu butoanele **Fă altă rezervare** și **Vezi rezervările mele**.

![Ecranul de rezervare cu calendarul săptămânal și panoul „Rezervare nouă”](imagini/03-rezervare.png)

*Ecranul de rezervare cu calendarul săptămânal și panoul „Rezervare nouă”*

### 5.3. Reguli validate la rezervare
Sistemul (atât browserul, cât și backend-ul) blochează rezervarea dacă:
- intervalul este în trecut sau ora de sfârșit nu este după ora de început;
- resursa are statusul `UNAVAILABLE` (scos din uz) sau cade într-o perioadă de indisponibilitate (`În revizie` / `Defect`);
- ziua este sâmbătă sau duminică (în interfața web) ori în afara programului `availability_windows` configurat în baza de date;
- durata depășește `max_consecutive_hours` (implicit 2 ore în interfață dacă nu e setat în baza de date) sau data depășește `max_advance_days` (implicit 14 zile în interfață);
- intervalul se suprapune cu o altă rezervare activă/aprobată/în așteptare.

### 5.4. „Rezervările mele”, anulare, prelungire și export
Pagina **Rezervările mele** conține:
- **4 carduri de sumar**: **Activă acum**, **Următoarea rezervare**, **În așteptare**, **Finalizate**.
- **Filtre**: **Status** (`Activă`, `În așteptare`, `Aprobată`, `Respinsă`, `Finalizată`), **Categorie**, **Perioadă** (**De la** / **Până la**) și buton **Resetează**.
- **Căutare, sortare și file**: căutare după resursă/scop/sală/clădire, sortare (**Sortare: dată**, **Sortare: resursă**, **Sortare: status**) și file (**Toate**, **Active**, **În așteptare**, **Aprobate**, **Respinse**, **Istoric**).
- **Active și viitoare**:
  - **Detalii**: deschide fereastra **Detalii rezervare** (inclusiv responsabilul și motivul deciziei).
  - **Anulează**: disponibil pe rezervările `Ciornă` (`DRAFT`), `În așteptare` (`PENDING`) și `Aprobată` (`APPROVED`) cu cel puțin `min_cancel_notice_hours` înainte de începere. În fereastra **Anulezi rezervarea?**, confirmați cu **Anulează rezervarea** (sau **Păstrează rezervarea**).
  - **Prelungește**: disponibil pe rezervările **În desfășurare** (`ACTIVE`). Deschide fereastra **Prelungești rezervarea?** și permite prelungirea cu **o oră** (**Prelungește cu o oră**), dacă nu depășește ora `20:00`, limita `max_consecutive_hours` și dacă ora următoare este liberă.
- **Istoric**: tabel cu rezervările finalizate, respinse, anulate sau expirate (4 pe pagină), coloană **Observații** (motivul respingerii), butoane **Detalii**, **Rezervă din nou** și **Exportă CSV** (descarcă fișierul `istoric-rezervari.csv` compatibil Excel, cu separator `;`).

> [!NOTE]
> În coloana din dreapta paginii **Rezervările mele**, panoul **Calendar** (mini-calendarul) este în curs de dezvoltare și afișează mesajul `În lucru – vezi TODO în ReservationSidebar.jsx.`.

![Pagina „Rezervările mele” cu cardurile de sumar, rezervările viitoare și panoul de notificări](imagini/04-rezervarile-mele.png)

*Pagina „Rezervările mele” cu cardurile de sumar, rezervările viitoare și panoul de notificări*

### 5.5. Calendar (`Calendar`)
Pagina **Calendarul meu** afișează rezervările proprii (cu excepția celor anulate) în două moduri:
- **Lună** sau **Săptămână**, cu navigare prin **Azi** și săgețile pentru perioada anterioară/următoare;
- Click pe o zi selectează ziua în panoul lateral din dreapta; click pe o rezervare deschide fereastra **Detalii rezervare**.

![Pagina „Calendarul meu” în vizualizarea pe lună cu panoul zilei selectate](imagini/05-calendar.png)

*Pagina „Calendarul meu” în vizualizarea pe lună cu panoul zilei selectate*

### 5.6. Echipe (`Echipe`)
Pagina **Echipele mele** permite crearea de echipe (**Echipă nouă** → **Numele echipei**, **Proiect (opțional)** → **Creează echipa**), adăugarea de membri de către coordonator (**Adaugă membru** → **Nume și prenume**, **Email universitar** → **Adaugă membrul**), eliminarea membrilor (**Elimină**) sau părăsirea echipei (**Părăsește echipa**).

> [!WARNING]
> **Funcționalitate păstrată doar în browser**: pagina **Echipe** nu este conectată la server. Datele sunt salvate exclusiv în `localStorage` (cheia `rrm-teams`), cu două echipe demonstrative inițiale. Echipele create sau modificate nu sunt vizibile altor utilizatori și nu se păstrează pe alt dispozitiv/browser.

---

## 6. Ghid administrator (`ADMINISTRATOR`)

Administratorii accesează meniul **Administrare** din bara de sus, care are trei file: **Resurse**, **Utilizatori și roluri** și **Cereri de aprobare**.

### 6.1. Gestionarea resurselor (`Administrare → Resurse`)
- **Adaugă resursă**: deschide formularul **Resursă nouă** cu câmpurile:
  - **Denumire** (obligatoriu, max 150 caractere);
  - **Categorie** (`Roboți`, `Aparate de măsură`, `Calcul (cluster, stații)`, `Săli de laborator`);
  - **Descriere**;
  - **Locație** (obligatoriu, din tabelul `locations`);
  - **Responsabil** (la o resursă nouă este implicit `Eu (implicit)`; la editare este obligatoriu);
  - **Stare**: **Disponibil pentru rezervări** (`AVAILABLE`) sau **Scos din uz (pe termen nedefinit)** (`UNAVAILABLE`);
  - Comutator **Rezervările necesită aprobare**.
  - Apăsați **Adaugă resursa** (sau **Salvează modificările** la **Editează**).
  - *Notă: formularul nu permite editarea câmpurilor `max_consecutive_hours`, `max_advance_days`, `min_cancel_notice_hours` sau `attributes`; la editare se păstrează valorile existente în baza de date.*
- **Șterge**: deschide confirmarea **Ștergi resursa?** → **Șterge resursa**. Dacă resursa are rezervări asociate, ștergerea este blocată de baza de date (eroare 409).

![Pagina „Administrare → Gestionare resurse” cu tabelul resurselor și acțiunile pe rând](imagini/06-resurse.png)

*Pagina „Administrare → Gestionare resurse” cu tabelul resurselor și acțiunile pe rând*

### 6.2. Indisponibilitate temporară (`În revizie` / `Defect`)
Pentru revizii sau defecțiuni temporare, folosiți butonul **Indisponibilitate** de pe rândul resursei (nu starea „Scos din uz”).

1. În fereastra **Indisponibilitate – \<resursă\>**, alegeți:
   - **Tip**: **În revizie** (`IN_REVIEW`) sau **Defect** (`DEFECT`);
   - **De la** și **Până la** (date calendaristice, nu pot începe în trecut și nu se pot suprapune cu o altă perioadă a aceleiași resurse);
   - **Detalii** (opțional, max 200 caractere).
2. **Previzualizare și impact asupra rezervărilor**:
   - Înainte de salvare, fereastra verifică automat rezervările din interval și afișează lista celor care se vor anula, iar butonul devine **Marchează indisponibil și anulează N** (sau **Marchează indisponibil** dacă nu sunt rezervări).
   - La salvare (valabil atât pentru **În revizie**, cât și pentru **Defect**):
     - Cererile **În așteptare** (`PENDING`) și rezervările **Aprobate** (`APPROVED`) care nu au început încă sunt trecute automat în **`CANCELLED`**, iar fiecare cercetător afectat primește o notificare cu motivul.
     - Rezervările **deja în desfășurare** nu sunt anulate automat, ci sunt afișate într-un avertisment separat pentru ca administratorul să anunțe cercetătorii direct.
3. **Gestionarea perioadelor existente**:
   - O perioadă viitoare poate fi ștearsă cu butonul **Anulează**.
   - O perioadă aflată în curs poate fi oprită cu butonul **Încheie acum** (data de sfârșit devine ziua de ieri).
   - *Atenție: anularea sau încheierea unei perioade de indisponibilitate nu reface rezervările care au fost deja anulate.*

![Fereastra „Indisponibilitate”](imagini/07-indisponibilitate.png)

*Fereastra „Indisponibilitate”*

### 6.3. Cereri de aprobare (`Administrare → Cereri de aprobare`)
- Afișează cererile viitoare cu status **În așteptare** (`PENDING`), filtrate implicit pe **Resursele mele** (resursele al căror responsabil sunteți); puteți comuta pe **Toate resursele**.
- Pentru fiecare cerere:
  - **Aprobă**: aprobă rezervarea (`APPROVED`) și trimite notificare cercetătorului.
  - **Respinge**: deschide fereastra **Respinge cererea**; câmpul **Motivul respingerii** este obligatoriu (minim 3 caractere, maxim 500) și va fi vizibil cercetătorului în notificare și în **Rezervările mele**. Apăsați **Respinge cererea**.
- Sub tabel se află secțiunea **Decizii recente** (ultimele 20 de decizii luate).

![Pagina „Administrare → Cereri de aprobare” cu butoanele Aprobă / Respinge și „Decizii recente”](imagini/08-cereri.png)

*Pagina „Administrare → Cereri de aprobare” cu butoanele Aprobă / Respinge și „Decizii recente”*

### 6.4. Utilizatori și roluri (`Administrare → Utilizatori și roluri`)
- Afișează toate conturile cu numele, departamentul, emailul și rolul curent.
- Folosiți butonul **Fă administrator** sau **Fă student / cercetător** și confirmați în fereastra **Schimbă rolul**.
- Restricții aplicate de server:
  - Nu vă puteți schimba propriul rol (în dreptul contului propriu apare **Contul tău**);
  - Platforma trebuie să păstreze mereu cel puțin un administrator;
  - Un administrator care este responsabil de una sau mai multe resurse nu poate fi retrogradat la cercetător până când resursele respective nu sunt mutate la alt responsabil.

---

## 7. Probleme frecvente și mesaje de eroare

Tabelul de mai jos conține mesajele reale din aplicație și soluțiile aferente:

| Mesaj de eroare exact (din cod) | Cauză | Ce trebuie să faceți |
| --- | --- | --- |
| `Lipsește JWT_SECRET din .env (vezi .env.example).` | Backend-ul a fost pornit fără variabila `JWT_SECRET` în `Backend-repo\.env`. | Completați `JWT_SECRET` cu un text lung și aleatoriu în `.env` și reporniți backend-ul. |
| `Nu am putut încărca resursele (...). Verifică dacă backend-ul rulează.` | Frontend-ul nu poate contacta `VITE_API_URL` (backend oprit, port greșit sau CORS blocat). | Verificați că backend-ul rulează (`http://localhost:8000/api/v1/health`) și că `CORS_ORIGIN` din `Backend-repo\.env` include adresa frontend-ului. |
| `Email sau parolă greșită.` | Email inexistent sau parolă incorectă la autentificare. | Verificați adresa și parola sau folosiți **Ai uitat parola?**. |
| `Folosește adresa de email a facultății (@usv.ro).` | La „Creează cont”, emailul nu corespunde domeniilor din `ALLOWED_EMAIL_DOMAINS`. | Folosiți emailul instituțional sau ajustați `ALLOWED_EMAIL_DOMAINS` în `Backend-repo\.env` și reporniți backend-ul. |
| `Există deja un cont cu acest email.` | Adresa de email este deja înregistrată în `users`. | Autentificați-vă cu acel email sau resetați parola din **Ai uitat parola?**. |
| `Linkul de resetare nu mai este valid. Cere unul nou din „Ai uitat parola?”.` | Linkul de resetare a expirat (> 30 minute), a fost deja folosit sau a fost înlocuit de o cerere mai nouă. | Solicitați un link nou din **Ai uitat parola?**. |
| `Sesiunea a expirat. Autentifică-te din nou.` | Token-ul JWT a expirat (`JWT_EXPIRES_IN`) sau a fost invalidat. | Autentificați-vă din nou în aplicație. |
| `Doar utilizatorii cu rolul de cercetător pot face rezervări` | Un utilizator cu rol `ADMINISTRATOR` a încercat să creeze o rezervare (blocat de trigger-ul `trg_reservations_researcher`). | Rezervările pot fi făcute doar de conturile cu rol `RESEARCHER`. |
| `Doar administratorii pot face această operație.` | Un utilizator fără rol `ADMINISTRATOR` a apelat o rută de administrare. | Rolul a fost schimbat sau contul este de cercetător; reîncărcați pagina. |
| `Intervalul se suprapune cu o rezervare existentă pentru această resursă` | O altă rezervare (`PENDING`, `APPROVED`, `ACTIVE`) ocupă deja intervalul ales. | Alegeți alt interval liber din calendar. |
| `Intervalul nu se încadrează în programul resursei` | Resursa are ferestre definite în `availability_windows`, iar intervalul ales este în afara lor sau acoperă mai multe zile. | Alegeți un interval într-o singură zi, în programul resursei. |
| `Resursa este indisponibilă în perioada aleasă (...)` | Intervalul se suprapune cu o perioadă `În revizie` sau `Defect`. | Alegeți o dată din afara perioadei de indisponibilitate. |
| `Rezervarea se poate anula cu cel puțin ... înainte de început` | Ați depășit termenul minim de anulare (`min_cancel_notice_hours`). | Rezervarea nu mai poate fi anulată din aplicație. |
| `Doar rezervările active sau viitoare se pot prelungi` | Rezervarea s-a încheiat deja sau are un status neeligibil. | Creați o rezervare nouă din catalog. |
| `Resursa nu poate fi ștearsă: are rezervări sau alte date asociate` | Încercați să ștergeți o resursă care are istoric de rezervări. | În loc de ștergere, editați resursa și setați **Stare: Scos din uz (pe termen nedefinit)**. |
| `Utilizatorul este responsabil de N resurse. Alege alt responsabil pentru ele înainte de a-i schimba rolul.` | Încercați să retrogradați un administrator care este responsabil pe resurse. | Din **Administrare → Resurse**, editați resursele respective și schimbați câmpul **Responsabil**. |
| `Platforma trebuie să aibă cel puțin un administrator.` | Încercați să retrogradați ultimul administrator rămas în sistem. | Promovați mai întâi alt utilizator la rolul de administrator. |
| `Cererea a fost deja tratată sau anulată` | Alt administrator a aprobat/respins cererea între timp sau cercetătorul a anulat-o. | Reîncărcați lista de cereri de aprobare. |
