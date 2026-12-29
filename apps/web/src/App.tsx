import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { createSessionClient, WebError } from "./session";
import type { Challenge, Principal } from "./session";

const client = createSessionClient();
const messages: Record<string, string> = {
  INVALID_CREDENTIALS: "El correo o la contraseña no son correctos.",
  SESSION_CHANGED:
    "Otra pestaña cambió de usuario. Recargá la página para continuar con la sesión actual.",
  INVALID_SESSION: "La sesión ya no está disponible. Volvé a ingresar.",
  INVALID_CHALLENGE: "La solicitud venció o ya no es válida. Volvé a ingresar.",
  RATE_LIMITED:
    "Demasiados intentos. Esperá un momento antes de volver a intentar.",
  ORIGIN_NOT_ALLOWED:
    "El acceso web local no está habilitado. Revisá la configuración de la API.",
  SERVICE_UNAVAILABLE: "El servicio no está disponible. Comprobá la conexión.",
  BROWSER_NOT_SUPPORTED:
    "Usá un navegador actualizado compatible con Web Locks.",
};
function errorMessage(error: unknown) {
  return error instanceof WebError
    ? (messages[error.code] ??
        "No pudimos confirmar la operación. Revisá el estado antes de volver a intentar.")
    : "No pudimos conectar con Gestión Hacienda. Revisá la conexión.";
}

export function App() {
  const [state, setState] = useState<
    "loading" | "login" | "challenge" | "authenticated"
  >("loading");
  const [user, setUser] = useState<Principal>();
  const [challenge, setChallenge] = useState<Challenge>();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const started = useRef(false);
  function signedIn(principal: Principal) {
    setUser(principal);
    setChallenge(undefined);
    setError("");
    setState("authenticated");
  }
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void client.restore().then(signedIn, (e: unknown) => {
      if (!(e instanceof WebError && e.status === 401))
        setError(errorMessage(e));
      setState("login");
    });
  }, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const result = await client.login(email, password);
      if (result.kind === "session") signedIn(result.user);
      else {
        setChallenge(result.challenge);
        setState("challenge");
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setPassword("");
      setBusy(false);
    }
  }
  async function replace() {
    if (!challenge) return;
    setBusy(true);
    setError("");
    try {
      signedIn(await client.replace(challenge));
    } catch (e) {
      setError(errorMessage(e));
      setChallenge(undefined);
      setState("login");
    } finally {
      setBusy(false);
    }
  }
  async function logout() {
    setBusy(true);
    setError("");
    try {
      await client.logout();
      setUser(undefined);
      setState("login");
    } catch (e) {
      if (e instanceof WebError && e.status === 401) {
        setUser(undefined);
        setState("login");
        setError(errorMessage(e));
      } else setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function check() {
    setBusy(true);
    setError("");
    try {
      try {
        signedIn(await client.me());
      } catch (e) {
        if (e instanceof WebError && e.status === 401)
          signedIn(await client.restore());
        else throw e;
      }
    } catch (e) {
      if (e instanceof WebError && e.status === 401) {
        setUser(undefined);
        setState("login");
      }
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="layout">
      <header className="top">
        <div className="brand">
          <span className="mark" aria-hidden="true">
            GH
          </span>
          <div>
            <strong>Gestión Hacienda</strong>
            <span>Cuentas Corrientes</span>
          </div>
        </div>
        {state === "authenticated" && (
          <button
            className="outline"
            disabled={busy}
            onClick={() => void logout()}
          >
            Cerrar sesión
          </button>
        )}
      </header>
      <main>
        {state === "loading" && (
          <section className="panel">
            <h1>Comprobando sesión</h1>
            <p role="status">Un momento, por favor.</p>
          </section>
        )}
        {state === "login" && (
          <section className="login panel">
            <h1>Ingresá a tu cuenta</h1>
            <p className="intro">
              Acceso exclusivo para usuarios de la consignataria.
            </p>
            <form onSubmit={submit}>
              <label htmlFor="email">Correo electrónico</label>
              <input
                id="email"
                type="email"
                autoComplete="username"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={busy}
              />
              <label htmlFor="password">Contraseña</label>
              <input
                id="password"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={busy}
              />
              {error && (
                <p className="error" role="alert">
                  {error}
                </p>
              )}
              <button className="primary" type="submit" disabled={busy}>
                {busy ? "Ingresando…" : "Ingresar"}
              </button>
            </form>
            <p className="help">
              ¿Necesitás ayuda? Contactá al administrador de la empresa.
            </p>
          </section>
        )}
        {state === "challenge" && (
          <section className="panel">
            <h1>Hay una sesión activa</h1>
            <p>
              Si continuás, se cerrará la sesión anterior de tu cuenta. ¿Querés
              reemplazarla?
            </p>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <div className="actions">
              <button
                className="outline"
                disabled={busy}
                onClick={() => {
                  setChallenge(undefined);
                  setState("login");
                  setError("");
                }}
              >
                Cancelar
              </button>
              <button
                className="primary"
                disabled={busy}
                onClick={() => void replace()}
              >
                {busy ? "Confirmando…" : "Reemplazar sesión"}
              </button>
            </div>
          </section>
        )}
        {state === "authenticated" && user && (
          <section className="panel summary">
            <h1>Bienvenido, {user.name}</h1>
            <p>Tu sesión está activa.</p>
            <dl>
              <dt>Correo</dt>
              <dd>{user.email}</dd>
              <dt>Perfil</dt>
              <dd>
                {user.isOwner
                  ? "Titular"
                  : user.role === "ADMIN"
                    ? "Administrador"
                    : "Empleado"}
              </dd>
            </dl>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <button
              className="outline"
              disabled={busy}
              onClick={() => void check()}
            >
              {busy ? "Comprobando…" : "Comprobar sesión"}
            </button>
            <p className="help">
              Los módulos comerciales se incorporarán en las próximas entregas.
            </p>
          </section>
        )}
      </main>
      <footer>Gestión Hacienda · Entorno de desarrollo local</footer>
    </div>
  );
}
