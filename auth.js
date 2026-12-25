// Registrazione, accesso e PROFILO di Messaggi Bisesi Gianluca.
//
// Messaggi ha le SUE registrazioni separate (regola di Gianluca 25/12/2026):
// l'account di accesso è quello tecnico del progetto Firebase condiviso,
// ma un utente esiste in Messaggi SOLO se crea qui il suo profilo Messaggi
// (documento «msg-utenti»/<uid> con nome visualizzato, nome utente univoco,
// foto facoltativa e info). La rubrica di Messaggi è fatta solo di questi
// profili: nessun elenco condiviso con gli altri siti.
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, onAuthStateChanged, createUserWithEmailAndPassword,
  signInWithEmailAndPassword, signInWithPopup, GoogleAuthProvider, signOut,
  sendEmailVerification
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, doc, getDoc, setDoc, updateDoc, runTransaction, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const cfg = window.FIREBASE_CONFIG || {};
export const configurato = cfg.apiKey && cfg.apiKey !== "DA_INSERIRE";

let auth = null;
let db = null;
if (configurato) {
  const app = initializeApp(cfg);
  auth = getAuth(app);
  db = getFirestore(app);
}
export { auth };

// Consenso ai ricontatti (regola ferrea iscrizioni + regola «Registrati con
// Google» del 25/12/2026): l'autorizzazione data con la casella obbligatoria
// alla registrazione email, o compresa nel bottone Google (testo accanto al
// bottone), viene salvata sul documento «utenti»/<uid> \u2014 lo stesso letto dai
// blocchi di verifica. Scrive solo se il consenso non risulta gi\u00e0 salvato.
async function salvaConsenso(user, fonte) {
  if (!db || !user) return;
  try {
    const rif = doc(db, "utenti", user.uid);
    const snap = await getDoc(rif);
    if (!snap.exists() || snap.data().autorizzazione !== true) {
      await setDoc(rif, {
        email: user.email || "",
        autorizzazione: true,
        consensoData: new Date().toISOString(),
        consensoFonte: fonte
      }, { merge: true });
    }
  } catch (e) { /* consenso non salvato: non bloccare mai l'accesso */ }
}


// --- Validazione nome utente (stesse regole di messaggi.js) ---
// Minuscole, lettere/numeri/punto/trattino basso, da 3 a 20 caratteri,
// inizia con lettera o numero, niente punti all'inizio/fine né doppi.
function normalizzaNomeUtente(testo) {
  return (testo || "").trim().toLowerCase().replace(/^@+/, "");
}
function validaNomeUtente(u) {
  if (!u) return "Scrivi un nome utente.";
  if (u.length < 3 || u.length > 20) return "Il nome utente deve avere da 3 a 20 caratteri.";
  if (!/^[a-z0-9._]+$/.test(u)) return "Usa solo lettere minuscole, numeri, punto e trattino basso.";
  if (!/^[a-z0-9]/.test(u)) return "Il nome utente deve iniziare con una lettera o un numero.";
  if (/[._]$/.test(u) || u.includes("..") || u.includes("__")) return "Niente punti o trattini doppi e niente punto alla fine.";
  return "";
}

function messaggio(testo, ok) {
  const el = document.getElementById("auth-msg");
  if (!el) return;
  el.textContent = testo;
  el.className = "auth-msg " + (ok ? "ok" : "errore");
  el.style.display = "block";
}

function msgProfilo(testo, ok) {
  const el = document.getElementById("profilo-msg");
  if (!el) return;
  el.textContent = testo;
  el.className = "auth-msg " + (ok ? "ok" : "errore");
  el.style.display = "block";
}

function erroreLeggibile(e) {
  const c = (e && e.code) || "";
  if (c.includes("email-already-in-use")) return "Questa email risulta già registrata: prova ad accedere.";
  if (c.includes("invalid-email")) return "L'indirizzo email non è scritto correttamente.";
  if (c.includes("weak-password")) return "La password è troppo debole: usa almeno 6 caratteri.";
  if (c.includes("invalid-credential") || c.includes("wrong-password") || c.includes("user-not-found"))
    return "Email o password non corretti.";
  if (c.includes("popup-closed")) return "La finestra di accesso Google è stata chiusa: riprova.";
  if (c.includes("unauthorized-domain")) return "Dominio non ancora autorizzato: la registrazione sarà attiva a breve.";
  return "Qualcosa non ha funzionato (" + (c || "errore") + "). Riprova tra poco.";
}

// Comprime un'immagine lato client: lato massimo e JPEG, finché sta sotto il tetto.
function comprimiFoto(file, latoMax, tettoByte) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      let scala = Math.min(1, latoMax / Math.max(img.width, img.height));
      let qualita = 0.82;
      let risultato = "";
      for (let giro = 0; giro < 8; giro++) {
        const w = Math.max(1, Math.round(img.width * scala));
        const h = Math.max(1, Math.round(img.height * scala));
        const cv = document.createElement("canvas");
        cv.width = w; cv.height = h;
        cv.getContext("2d").drawImage(img, 0, 0, w, h);
        risultato = cv.toDataURL("image/jpeg", qualita);
        const byte = Math.round((risultato.length - risultato.indexOf(",") - 1) * 3 / 4);
        if (byte <= tettoByte) break;
        if (qualita > 0.45) qualita -= 0.12; else scala *= 0.8;
      }
      resolve(risultato);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("foto non leggibile")); };
    img.src = url;
  });
}

async function otpVerificato(u) {
  try {
    const snap = await getDoc(doc(db, "utenti", u.uid));
    return snap.exists() && snap.data().otpVerificato === true;
  } catch (e) { return false; }
}

// Aggiorna il link nel menu in base allo stato di accesso.
const link = document.getElementById("auth-link");
if (auth && link) {
  onAuthStateChanged(auth, (u) => {
    link.textContent = u ? "Il mio account" : "Accedi";
  });
}

// Logica della pagina account (presente solo in account.html).
const boxFuori = document.getElementById("box-non-autenticato");
if (boxFuori) {
  if (!configurato) {
    messaggio("La registrazione è in fase di attivazione: riprova più tardi, oppure contattaci via email.", false);
  } else {
    const boxDentro = document.getElementById("box-autenticato");
    const sezioneProfilo = document.getElementById("sezione-profilo");
    const formProfilo = document.getElementById("form-profilo");
    const profiloEsistente = document.getElementById("profilo-esistente");
    let utenteCorrente = null;
    let profiloCorrente = null;
    let fotoScelta = null; // dataURL della nuova foto, se l'utente l'ha scelta

    function iniziali(nome) {
      return (nome || "?").trim().split(/\s+/).map((p) => p[0]).slice(0, 2).join("").toUpperCase();
    }

    function mostraAvatar(el, profilo) {
      if (!el) return;
      el.innerHTML = "";
      if (profilo && profilo.foto) {
        const im = document.createElement("img");
        im.src = profilo.foto;
        im.alt = "";
        el.appendChild(im);
      } else {
        el.textContent = iniziali(profilo ? profilo.nome : "?");
      }
    }

    async function caricaProfilo(u) {
      try {
        const snap = await getDoc(doc(db, "msg-utenti", u.uid));
        profiloCorrente = snap.exists() ? Object.assign({ uid: u.uid }, snap.data()) : null;
      } catch (e) { profiloCorrente = null; }
      return profiloCorrente;
    }

    function aggiornaSezioneProfilo() {
      if (!sezioneProfilo || !utenteCorrente) return;
      const verificato = utenteCorrente.emailVerified || utenteCorrente._otpOk;
      if (!verificato) {
        sezioneProfilo.style.display = "block";
        if (formProfilo) formProfilo.style.display = "none";
        if (profiloEsistente) profiloEsistente.style.display = "none";
        msgProfilo("Prima verifica la tua email (link di conferma o codice via email): appena l'account è attivo potrai creare il tuo profilo Messaggi.", false);
        return;
      }
      sezioneProfilo.style.display = "block";
      if (profiloCorrente) {
        if (formProfilo) formProfilo.style.display = "none";
        if (profiloEsistente) {
          profiloEsistente.style.display = "block";
          mostraAvatar(document.getElementById("pv-avatar"), profiloCorrente);
          const n = document.getElementById("pv-nome"); if (n) n.textContent = profiloCorrente.nome || "";
          const un = document.getElementById("pv-username"); if (un) un.textContent = "@" + (profiloCorrente.username || "");
          const inf = document.getElementById("pv-info"); if (inf) inf.textContent = profiloCorrente.info || "";
        }
      } else {
        if (profiloEsistente) profiloEsistente.style.display = "none";
        if (formProfilo) {
          formProfilo.style.display = "block";
          const titolo = document.getElementById("pf-titolo");
          if (titolo) titolo.textContent = "Crea il tuo profilo Messaggi";
          const un = document.getElementById("pf-username");
          if (un) { un.disabled = false; }
          const notaU = document.getElementById("pf-username-nota");
          if (notaU) notaU.textContent = "È il nome con cui gli altri ti trovano in Messaggi: non si potrà cambiare, sceglilo bene.";
        }
      }
    }

    onAuthStateChanged(auth, async (u) => {
      utenteCorrente = u;
      if (u) {
        boxFuori.style.display = "none";
        if (boxDentro) {
          boxDentro.style.display = "block";
          const em = document.getElementById("auth-email");
          if (em) em.textContent = u.email;
          // Avviso verifica email: senza verifica non si può usare Messaggi.
          let avv = document.getElementById("avviso-verifica");
          if (!u.emailVerified) {
            if (!avv) {
              avv = document.createElement("div");
              avv.id = "avviso-verifica";
              avv.className = "auth-box";
              avv.innerHTML = "<p><strong>Email da verificare.</strong> Ti abbiamo inviato un'email con un link di verifica: cliccalo per attivare l'account. Senza la verifica non puoi usare Messaggi.</p>" +
                '<p><button type="button" id="btn-reinvia-verifica" class="pulsante">Reinvia email di verifica</button></p>';
              boxDentro.insertBefore(avv, boxDentro.firstChild);
              document.getElementById("btn-reinvia-verifica").addEventListener("click", async () => {
                try {
                  await sendEmailVerification(auth.currentUser);
                  messaggio("Email di verifica inviata di nuovo: controlla la tua casella (anche lo spam).", true);
                } catch (e) { messaggio(erroreLeggibile(e), false); }
              });
            }
          } else if (avv) { avv.remove(); }
        }
        u._otpOk = await otpVerificato(u);
        await caricaProfilo(u);
        aggiornaSezioneProfilo();
        document.dispatchEvent(new CustomEvent("auth-pronto", { detail: { user: u } }));
      } else {
        boxFuori.style.display = "block";
        if (boxDentro) boxDentro.style.display = "none";
        profiloCorrente = null;
      }
    });

    const fReg = document.getElementById("form-registrazione");
    if (fReg) fReg.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      try {
        const cred = await createUserWithEmailAndPassword(auth,
          document.getElementById("reg-email").value.trim(),
          document.getElementById("reg-password").value);
        const consEmail = fReg.querySelector('input[name="Autorizzazione_email"]');
        if (consEmail && consEmail.checked) await salvaConsenso(cred.user, "email");
        try { await sendEmailVerification(cred.user); } catch (e) {}
        messaggio("Registrazione completata! Ti abbiamo inviato un'email di verifica: clicca il link nell'email per attivare l'account. Poi torna qui e crea il tuo profilo Messaggi con il tuo nome utente.", true);
      } catch (e) { messaggio(erroreLeggibile(e), false); }
    });

    const fLog = document.getElementById("form-accesso");
    if (fLog) fLog.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      try {
        await signInWithEmailAndPassword(auth,
          document.getElementById("log-email").value.trim(),
          document.getElementById("log-password").value);
        messaggio("Accesso effettuato: bentornato!", true);
      } catch (e) { messaggio(erroreLeggibile(e), false); }
    });

    const bGoogle = document.getElementById("btn-google");
    if (bGoogle) bGoogle.addEventListener("click", async () => {
      try {
        const credG = await signInWithPopup(auth, new GoogleAuthProvider());
        await salvaConsenso(credG.user, "google");
        messaggio("Accesso con Google effettuato!", true);
      } catch (e) { messaggio(erroreLeggibile(e), false); }
    });
    const bGoogleReg = document.getElementById("btn-google-reg");
    if (bGoogleReg) bGoogleReg.addEventListener("click", () => { if (bGoogle) bGoogle.click(); });

    const bEsci = document.getElementById("btn-esci");
    if (bEsci) bEsci.addEventListener("click", async () => { await signOut(auth); });

    // --- Foto del profilo: scelta e anteprima ---
    const inputFoto = document.getElementById("pf-foto");
    if (inputFoto) inputFoto.addEventListener("change", async () => {
      const f = inputFoto.files && inputFoto.files[0];
      if (!f) { fotoScelta = null; return; }
      if (!/^image\//.test(f.type)) { msgProfilo("Scegli un file immagine per la foto profilo.", false); return; }
      try {
        fotoScelta = await comprimiFoto(f, 256, 120 * 1024);
        const ant = document.getElementById("pf-foto-anteprima");
        if (ant) { ant.src = fotoScelta; ant.style.display = "inline-block"; }
        msgProfilo("Foto pronta: verrà salvata col profilo (compressa, resta sotto i 120 KB).", true);
      } catch (e) {
        fotoScelta = null;
        msgProfilo("Non riesco a leggere questa foto: provane un'altra.", false);
      }
    });

    // --- Modifica profilo: riapre il modulo con i dati attuali ---
    const bModifica = document.getElementById("btn-modifica-profilo");
    if (bModifica) bModifica.addEventListener("click", () => {
      if (!profiloCorrente || !formProfilo) return;
      profiloEsistente.style.display = "none";
      formProfilo.style.display = "block";
      document.getElementById("pf-titolo").textContent = "Modifica il tuo profilo Messaggi";
      document.getElementById("pf-nome").value = profiloCorrente.nome || "";
      const un = document.getElementById("pf-username");
      un.value = profiloCorrente.username || "";
      un.disabled = true; // il nome utente non si cambia
      document.getElementById("pf-username-nota").textContent = "Il nome utente non si può cambiare.";
      document.getElementById("pf-info").value = profiloCorrente.info || "";
      const ant = document.getElementById("pf-foto-anteprima");
      if (ant && profiloCorrente.foto) { ant.src = profiloCorrente.foto; ant.style.display = "inline-block"; }
      fotoScelta = null;
    });

    // --- Creazione / salvataggio del profilo ---
    if (formProfilo) formProfilo.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const u = auth.currentUser;
      if (!u) { msgProfilo("Devi prima accedere con il tuo account.", false); return; }
      const nome = document.getElementById("pf-nome").value.trim();
      const info = document.getElementById("pf-info").value.trim().slice(0, 120);
      if (!nome) { msgProfilo("Scrivi il nome da mostrare agli altri (per esempio il tuo nome e cognome).", false); return; }
      const btn = document.getElementById("btn-salva-profilo");
      if (btn) btn.disabled = true;
      try {
        if (profiloCorrente) {
          // Modifica: nome, info e foto (il nome utente resta quello).
          const dati = { nome: nome, info: info };
          if (fotoScelta) dati.foto = fotoScelta;
          await updateDoc(doc(db, "msg-utenti", u.uid), dati);
          profiloCorrente = Object.assign({}, profiloCorrente, dati);
          msgProfilo("Profilo aggiornato!", true);
        } else {
          // Creazione: nome utente univoco, reclamato in transazione.
          const username = normalizzaNomeUtente(document.getElementById("pf-username").value);
          const errU = validaNomeUtente(username);
          if (errU) { msgProfilo(errU, false); return; }
          const rifNome = doc(db, "msg-nomiutente", username);
          const rifProfilo = doc(db, "msg-utenti", u.uid);
          await runTransaction(db, async (tx) => {
            const occupato = await tx.get(rifNome);
            if (occupato.exists() && occupato.data().uid !== u.uid) {
              throw new Error("username-occupato");
            }
            tx.set(rifNome, { uid: u.uid });
            tx.set(rifProfilo, {
              nome: nome,
              username: username,
              email: (u.email || "").trim(),
              emailLower: (u.email || "").trim().toLowerCase(),
              info: info,
              foto: fotoScelta || "",
              bloccati: [],
              creatoIl: serverTimestamp(),
              ultimoAccesso: Date.now(),
              online: true
            });
          });
          profiloCorrente = await caricaProfilo(u);
          msgProfilo("Profilo Messaggi creato! Ora puoi entrare in Messaggi, aggiungere contatti con nome utente o email e iniziare a scrivere.", true);
        }
        fotoScelta = null;
        aggiornaSezioneProfilo();
      } catch (e) {
        if (e && e.message === "username-occupato") {
          msgProfilo("Questo nome utente è già preso da un'altra persona: provane un altro.", false);
        } else {
          msgProfilo("Non sono riuscito a salvare il profilo (" + ((e && e.code) || "errore") + "). Riprova tra poco.", false);
        }
      } finally {
        if (btn) btn.disabled = false;
      }
    });
  }
}
