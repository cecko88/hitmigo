
const SUPABASE_URL =
  "https://rklrptqfxggojjvpsqzj.supabase.co";

const SUPABASE_KEY =
  "sb_publishable_Jf9KpJ-E3F3PrEsFDBsQIw_bGZmjSow";

const REMEMBER_SESSION = "hitmigo-remember-session";
const authStorage = {
  getItem(key) { return sessionStorage.getItem(key) ?? localStorage.getItem(key); },
  setItem(key, value) {
    const temporary = sessionStorage.getItem(REMEMBER_SESSION) === "no";
    (temporary ? localStorage : sessionStorage).removeItem(key);
    (temporary ? sessionStorage : localStorage).setItem(key, value);
  },
  removeItem(key) { sessionStorage.removeItem(key); localStorage.removeItem(key); }
};
function chooseRememberMe() {
  const remember = document.getElementById("auth-remember-me")?.checked !== false;
  sessionStorage.setItem(REMEMBER_SESSION, remember ? "yes" : "no");
}
const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storage: authStorage }
});

// Регистрация
async function registerUser(email, password) {
  chooseRememberMe();
  const { data, error } = await db.auth.signUp({
    email,
    password,
    options: {
      emailRedirectTo:
        "https://cecko88.github.io/hitmigo/"
    }
  });

  if (error) {
    throw new Error(error.message);
  }

  if (data.user && Array.isArray(window.dataLayer)) {
    window.dataLayer.push({ event: data.session ? "hitmigo_sign_up" : "hitmigo_registration_pending", method: "email" });
  }
  alert(data.session ? "Регистрацията е успешна!" : "Провери имейла си за потвърждение!");
  return data;
}

// Вход
async function loginUser(email, password) {
  chooseRememberMe();
  const { data, error } =
    await db.auth.signInWithPassword({
      email,
      password
    });

  if (error) {
    throw new Error(error.message);
  }

  alert("Успешен вход в Hitmigo!");
  return data;
}

// Изход
async function logoutUser() {
  const { error } = await db.auth.signOut();

  if (error) {
    throw new Error(error.message);
  }

  alert("Излезе успешно от профила.");
}
