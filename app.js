(() => {
  "use strict";

  const API_BASE = "https://dsp-secret-santa-api.steelrework.com";
  const TOKEN_KEY = "dsp-secret-santa:token";
  const LEGACY_STORAGE_KEY = "dsp-secret-santa:v1";
  const DISCORD_AUTH_KEY = "dsp-secret-santa:discord-pkce";

  // Публичная конфигурация сезона. Роль организатора подтверждает сервер:
  // список email и Discord ID задаётся в server.js (ORGANIZER_EMAILS / ORGANIZER_DISCORD_IDS).
  const SITE_CONFIG = {
    organizerEmails: ["detrik164@gmail.com"],
    organizerDiscordIds: [],
    discord: {
      clientId: "1585633337181995070",
      redirectUri: "https://dsp-server.github.io/Secret-Santa/",
      scope: "identify email"
    },
    rules: [
      {
        title: "Общие правила",
        items: [
          "Участвуйте только если готовы получить подарок и подготовить его для другого участника.",
          "Относитесь к участникам уважительно: без оскорблений, давления, травли и раскрытия чужих данных.",
          "После начала розыгрыша состав участников и пары считаются зафиксированными.",
          "Если обстоятельства изменились, заранее напишите организатору, а не пропадайте молча."
        ]
      },
      {
        title: "Желания",
        items: [
          "Пишите адекватные и выполнимые пожелания: подойдут обычные и цифровые подарки.",
          "Подарок должен стоить не больше 500 рублей.",
          "Не указывайте политические, оскорбляющие, осуждающие или провокационные пожелания.",
          "Запрещены материалы 18+, опасные, незаконные и нарушающие правила сервиса."
        ]
      },
      {
        title: "Ссылки",
        items: [
          "Добавляйте только безопасные ссылки, которые действительно помогают выбрать подарок.",
          "Ссылки должны вести на нужный товар, список или пример, а не на подозрительные страницы.",
          "Не размещайте ссылки на материалы 18+, политический контент, вредоносные файлы и сбор личных данных.",
          "Ссылка — это ориентир, а не требование купить ровно этот товар."
        ]
      },
      {
        title: "Дополнительные пожелания",
        items: [
          "Можно указать размер, любимый цвет, хобби, аллергии и другие полезные детали.",
          "Не публикуйте пароли, адрес проживания, номера документов и другие лишние личные данные.",
          "Дополнительные заметки тоже должны оставаться в рамках бюджета и уважительного общения.",
          "Организатор может скрыть или попросить изменить пункт, который нарушает правила."
        ]
      }
    ]
  };
  const RULES_CONTENT = SITE_CONFIG.rules;

  const AVATAR_LETTERS = { lilac: "А", pink: "К", blue: "М", green: "С", orange: "Д" };
  const AVATAR_CLASS = {
    lilac: "avatar-lilac",
    pink: "avatar-pink",
    blue: "avatar-blue",
    green: "avatar-green",
    orange: "avatar-orange"
  };
  const NICKNAME_COLORS = {
    lilac: "Сиреневый",
    aurora: "Аврора",
    rose: "Розовый",
    gold: "Золото",
    custom: "Свой цвет"
  };
  const NICKNAME_FONTS = {
    clean: "Нейтральный",
    serif: "Элегантный",
    display: "Мягкий",
    mono: "Технический",
    comic: "Комикс",
    script: "Рукописный",
    rounded: "Игровой",
    gothic: "Готический",
    typewriter: "Печатная машинка",
    unbounded: "Unbounded — широкий",
    playfair: "Playfair — журнальный",
    balsamiq: "Balsamiq — дружелюбный",
    caveat: "Caveat — рукописный",
    badscript: "Bad Script — каллиграфия",
    comfortaa: "Comfortaa — округлый",
    pixel: "Press Start — пиксельный",
    glitch: "Rubik Glitch — глитч",
    ruslan: "Ruslan — сказочный",
    russo: "Russo One — мощный",
    neucha: "Neucha — почерк",
    ptmono: "PT Mono — код"
  };
  const NICKNAME_FONT_GROUPS = [
    {
      label: "Необычные",
      keys: [
        "unbounded", "playfair", "balsamiq", "caveat", "badscript", "comfortaa",
        "pixel", "glitch", "ruslan", "russo", "neucha", "ptmono"
      ]
    },
    {
      label: "Классические",
      keys: ["clean", "serif", "display", "mono", "comic", "script", "rounded", "gothic", "typewriter"]
    }
  ];

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

  const defaultState = {
    revision: 0,
    drawStarted: false,
    drawStartedAt: null,
    participants: [],
    users: [],
    rules: SITE_CONFIG.rules,
    assignments: {},
    me: null,
    serverTime: 0,
    activeView: "home"
  };

  let state = { ...defaultState };
  let authMode = "login";
  let selectedAvatar = "lilac";
  let selectedAvatarUrl = "";
  let toastTimer;
  let cropEditor = null;
  let cropDrag = null;
  const CROP_SIZE = 320;

  let wishDirty = false;
  let wishSaved = false;
  let wishDraftUserId = null;
  let profileDirty = false;
  let profileDraft = null;
  let rulesDirty = false;
  let rulesDraft = null;

  let refreshInFlight = false;
  let refreshTimer = null;
  let lastRenderSignature = "";
  let authSubmitting = false;
  let discordBusy = false;

  /* ---------- Токен и API ---------- */

  function getToken() {
    try {
      return localStorage.getItem(TOKEN_KEY) || "";
    } catch {
      return "";
    }
  }

  function setToken(token) {
    try {
      if (token) localStorage.setItem(TOKEN_KEY, token);
      else localStorage.removeItem(TOKEN_KEY);
    } catch {
      /* приватный режим — сессия проживёт до перезагрузки */
    }
  }

  function clearToken() {
    setToken("");
  }

  // Запросы к API идут как «простые» CORS-запросы: POST с Content-Type
  // text/plain и токеном сессии в теле JSON. Так браузер не делает preflight,
  // который шлюз отклоняет для сторонних доменов вроде github.io.
  async function apiFetch(path, options = {}) {
    const token = getToken();
    let payload = {};
    if (options.body) {
      try {
        const parsed = JSON.parse(options.body);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) payload = parsed;
      } catch {
        payload = {};
      }
    }
    if (token) payload.token = token;

    let response;
    try {
      response = await fetch(`${API_BASE}${path}`, {
        method: "POST",
        mode: "cors",
        headers: { "Content-Type": "text/plain;charset=UTF-8" },
        body: JSON.stringify(payload)
      });
    } catch {
      const error = new Error("Нет связи с сервером. Проверьте интернет и попробуйте снова.");
      error.status = 0;
      error.code = "NETWORK_ERROR";
      throw error;
    }

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || `Ошибка сервера (${response.status}).`);
      error.status = response.status;
      error.code = data.code || "";
      throw error;
    }
    return data;
  }

  /* ---------- Состояние ---------- */

  function resetDrafts() {
    wishDirty = false;
    wishSaved = false;
    wishDraftUserId = null;
    profileDirty = false;
    profileDraft = null;
    rulesDirty = false;
    rulesDraft = null;
  }

  function applyServerState(data) {
    if (!data || typeof data !== "object") return;
    const prevMeId = state.me?.id || null;
    state = {
      revision: Number(data.revision) || 0,
      drawStarted: Boolean(data.drawStarted),
      drawStartedAt: data.drawStartedAt || null,
      participants: Array.isArray(data.participants) ? data.participants : [],
      users: Array.isArray(data.users) ? data.users : [],
      rules: Array.isArray(data.rules) && data.rules.length ? data.rules : SITE_CONFIG.rules,
      assignments: data.assignments && typeof data.assignments === "object" ? data.assignments : {},
      me: data.me || null,
      serverTime: data.serverTime || Date.now(),
      activeView: state.activeView || "home"
    };

    if ((state.me?.id || null) !== prevMeId) resetDrafts();
    if (!state.me) resetDrafts();
    if (state.me && !profileDirty) profileDraft = null;
    if (state.me && wishDraftUserId !== state.me.id) {
      wishDirty = false;
      wishSaved = false;
      wishDraftUserId = state.me.id;
    }
  }

  function currentParticipant() {
    if (!state.me) return null;
    return state.participants.find((person) => person.userId === state.me.id) || null;
  }

  function findUser(id) {
    return state.users.find((user) => user.id === id) || null;
  }

  function renderSignature() {
    return [
      state.revision,
      state.me?.id || "",
      state.drawStarted ? 1 : 0,
      state.participants.length,
      state.activeView
    ].join(":");
  }

  /* ---------- Форматирование ---------- */

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;"
    }[char]));
  }

  function sanitizeHexColor(value) {
    return /^#[0-9a-f]{6}$/i.test(value || "") ? value : "";
  }

  function formatDate(timestamp) {
    return new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short" }).format(new Date(timestamp));
  }

  function participantLabel(count) {
    if (count % 10 === 1 && count % 100 !== 11) return `${count} участник`;
    if ([2, 3, 4].includes(count % 10) && ![12, 13, 14].includes(count % 100)) return `${count} участника`;
    return `${count} участников`;
  }

  function nicknameClass(user) {
    const style = user?.nicknameStyle || {};
    const color = NICKNAME_COLORS[style.color] ? style.color : "lilac";
    const font = NICKNAME_FONTS[style.font] ? style.font : "clean";
    return `nickname nickname-${color} font-${font}`;
  }

  function nicknameMarkup(user, tag = "span", extraClass = "") {
    const customColor = sanitizeHexColor(user?.nicknameStyle?.customColor);
    const style = customColor ? ` style="--nickname-custom-color:${customColor}"` : "";
    return `<${tag} class="${nicknameClass(user)} ${extraClass}"${style}>${escapeHtml(user?.nickname || "Участник")}</${tag}>`;
  }

  function avatarMarkup(user, large = false) {
    const sizeClass = large ? "profile-avatar-large" : "participant-avatar";
    const avatar = user?.avatar || "lilac";
    const avatarUrl = user?.avatarUrl || "";
    const fallback = (user?.nickname || AVATAR_LETTERS[avatar] || "У").slice(0, 1).toUpperCase();
    const content = avatarUrl
      ? `<img class="avatar-photo" src="${escapeHtml(avatarUrl)}" alt="" />`
      : escapeHtml(fallback);
    return `<span class="${sizeClass} ${AVATAR_CLASS[avatar] || AVATAR_CLASS.lilac}">${content}</span>`;
  }

  function showToast(message) {
    const toast = $("#toast");
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add("is-visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("is-visible"), 3600);
  }

  function setConnectionState(online) {
    const pill = $("#connection-pill");
    const text = $("#connection-text");
    if (!pill || !text) return;
    pill.classList.toggle("is-offline", !online);
    text.textContent = online ? "Лобби онлайн" : "Нет связи с сервером";
  }

  /* ---------- Аватар и кадрирование ---------- */

  function readAvatarFile(file) {
    return new Promise((resolve, reject) => {
      if (!file) return reject(new Error("Файл не выбран."));
      if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
        return reject(new Error("Поддерживаются PNG, JPG и WebP."));
      }
      if (file.size > 2 * 1024 * 1024) return reject(new Error("Файл должен быть меньше 2 МБ."));
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("Не удалось прочитать файл."));
      reader.onload = () => {
        const image = new Image();
        image.onerror = () => reject(new Error("Файл не похож на изображение."));
        image.onload = () => resolve({ src: reader.result, image });
        image.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function cropMetrics() {
    if (!cropEditor) return null;
    const { image, zoom } = cropEditor;
    const baseScale = Math.max(CROP_SIZE / image.width, CROP_SIZE / image.height);
    const scale = baseScale * zoom;
    const width = image.width * scale;
    const height = image.height * scale;
    const maxX = Math.max(0, (width - CROP_SIZE) / 2);
    const maxY = Math.max(0, (height - CROP_SIZE) / 2);
    cropEditor.x = clamp(cropEditor.x, -maxX, maxX);
    cropEditor.y = clamp(cropEditor.y, -maxY, maxY);
    return {
      scale,
      x: (CROP_SIZE - width) / 2 + cropEditor.x,
      y: (CROP_SIZE - height) / 2 + cropEditor.y
    };
  }

  function renderCropCanvas() {
    const canvas = $("#avatar-crop-canvas");
    if (!canvas || !cropEditor) return;
    const context = canvas.getContext("2d");
    const metrics = cropMetrics();
    context.clearRect(0, 0, CROP_SIZE, CROP_SIZE);
    context.fillStyle = "#171421";
    context.fillRect(0, 0, CROP_SIZE, CROP_SIZE);
    context.save();
    context.beginPath();
    context.arc(CROP_SIZE / 2, CROP_SIZE / 2, CROP_SIZE / 2 - 2, 0, Math.PI * 2);
    context.clip();
    context.drawImage(
      cropEditor.image,
      metrics.x,
      metrics.y,
      cropEditor.image.width * metrics.scale,
      cropEditor.image.height * metrics.scale
    );
    context.restore();
    context.beginPath();
    context.arc(CROP_SIZE / 2, CROP_SIZE / 2, CROP_SIZE / 2 - 2, 0, Math.PI * 2);
    context.strokeStyle = "rgba(255, 255, 255, .72)";
    context.lineWidth = 3;
    context.stroke();
    const zoom = $("#avatar-crop-zoom");
    const output = $("#avatar-crop-zoom-value");
    if (zoom) zoom.value = cropEditor.zoom;
    if (output) output.textContent = `${Math.round(cropEditor.zoom * 100)}%`;
  }

  async function openAvatarCrop(file, target) {
    try {
      const result = await readAvatarFile(file);
      cropEditor = { image: result.image, target, zoom: 1, x: 0, y: 0 };
      $("#avatar-crop-modal").hidden = false;
      document.body.style.overflow = "hidden";
      renderCropCanvas();
    } catch (error) {
      showToast(error.message);
    }
  }

  function closeAvatarCrop() {
    cropEditor = null;
    cropDrag = null;
    $("#avatar-crop-modal").hidden = true;
    if ($("#auth-modal").hidden) document.body.style.overflow = "";
  }

  function resetAvatarCrop() {
    if (!cropEditor) return;
    cropEditor.zoom = 1;
    cropEditor.x = 0;
    cropEditor.y = 0;
    renderCropCanvas();
  }

  function updateAuthAvatarPreview() {
    const preview = $("#auth-avatar-preview");
    if (!preview) return;
    preview.hidden = !selectedAvatarUrl;
    preview.innerHTML = selectedAvatarUrl
      ? `<img class="avatar-photo" src="${escapeHtml(selectedAvatarUrl)}" alt="" />`
      : "";
  }

  function saveAvatarCrop() {
    if (!cropEditor) return;
    const output = document.createElement("canvas");
    output.width = CROP_SIZE;
    output.height = CROP_SIZE;
    const context = output.getContext("2d");
    const metrics = cropMetrics();
    context.fillStyle = "#171421";
    context.fillRect(0, 0, CROP_SIZE, CROP_SIZE);
    context.drawImage(
      cropEditor.image,
      metrics.x,
      metrics.y,
      cropEditor.image.width * metrics.scale,
      cropEditor.image.height * metrics.scale
    );
    const avatarUrl = output.toDataURL("image/jpeg", .86);
    const target = cropEditor.target;

    if (target === "auth") {
      selectedAvatarUrl = avatarUrl;
      selectedAvatar = "lilac";
      $$(".avatar-option[data-avatar]").forEach((button) => button.classList.toggle("is-selected", button.dataset.avatar === selectedAvatar));
      updateAuthAvatarPreview();
      closeAvatarCrop();
      showToast("Аватарка готова. Она сохранится вместе с профилем.");
      return;
    }

    const draft = ensureProfileDraft();
    if (draft) {
      draft.avatarUrl = avatarUrl;
      draft.avatar = "lilac";
      profileDirty = true;
      closeAvatarCrop();
      render({ forceProfile: true });
      showToast("Кадр сохранён. Нажмите «Сохранить профиль».");
    } else {
      closeAvatarCrop();
    }
  }

  /* ---------- Черновики профиля ---------- */

  function ensureProfileDraft() {
    const user = state.me;
    if (!user) return null;
    if (!profileDraft || profileDraft.userId !== user.id) {
      profileDraft = {
        userId: user.id,
        nickname: user.nickname || "",
        avatar: user.avatar || "lilac",
        avatarUrl: user.avatarUrl || "",
        nicknameStyle: {
          color: user.nicknameStyle?.color || "lilac",
          font: user.nicknameStyle?.font || "clean",
          customColor: sanitizeHexColor(user.nicknameStyle?.customColor) || "#c7b1ff"
        }
      };
    }
    return profileDraft;
  }

  function syncProfileDraftFromDom() {
    const draft = ensureProfileDraft();
    if (!draft) return null;
    const nicknameInput = $("#profile-nickname");
    if (nicknameInput) draft.nickname = nicknameInput.value.trim();
    const color = $("#profile-nickname-color");
    const font = $("#profile-nickname-font");
    const custom = $("#profile-nickname-custom-color");
    if (color) draft.nicknameStyle.color = color.value;
    if (font) draft.nicknameStyle.font = font.value;
    if (custom) draft.nicknameStyle.customColor = sanitizeHexColor(custom.value) || "#c7b1ff";
    return draft;
  }

  function updateNicknamePreview() {
    const draft = syncProfileDraftFromDom();
    const preview = $("#nickname-preview");
    if (!draft || !preview) return;
    preview.innerHTML = nicknameMarkup({
      nickname: draft.nickname || state.me?.nickname || "Участник",
      nicknameStyle: draft.nicknameStyle
    }, "strong");
  }

  /* ---------- Модальное окно входа ---------- */

  function setAuthMode(mode) {
    authMode = mode === "register" ? "register" : "login";
    const registering = authMode === "register";
    $$(".auth-tab").forEach((tab) => tab.classList.toggle("is-active", tab.dataset.authMode === authMode));
    $("#auth-title").innerHTML = registering ? "Создать своё<br /><em>маленькое чудо</em>" : "Войти в своё<br /><em>маленькое чудо</em>";
    $("#auth-submit").textContent = registering ? "Создать профиль" : "Войти";
    $("#nickname-field").hidden = !registering;
    $("#avatar-picker").hidden = !registering;
    const claimField = $("#claim-code-field");
    if (claimField) claimField.hidden = !registering;
    $("#auth-nickname").required = registering;
    $("#auth-password").autocomplete = registering ? "new-password" : "current-password";
  }

  function openAuth(mode = "login") {
    setAuthMode(mode);
    $("#auth-modal").hidden = false;
    document.body.style.overflow = "hidden";
    updateAuthAvatarPreview();
    setTimeout(() => {
      const field = authMode === "register" ? $("#auth-nickname") : $("#auth-email");
      if (field) field.focus();
    }, 40);
  }

  function closeAuth() {
    $("#auth-modal").hidden = true;
    if ($("#avatar-crop-modal").hidden) document.body.style.overflow = "";
  }

  /* ---------- Рендер ---------- */

  function render(options = {}) {
    const view = state.activeView || "home";
    $$("[data-view-panel]").forEach((panel) => {
      const active = panel.id === `view-${view}`;
      panel.hidden = !active;
      panel.classList.toggle("is-visible", active);
    });
    $$(".nav-link").forEach((link) => link.classList.toggle("is-active", link.dataset.view === view));
    renderHeader();
    renderHome();
    renderLobby();
    renderWishForm(Boolean(options.forceWish));
    renderProfile(Boolean(options.forceProfile));
    renderRules();
    lastRenderSignature = renderSignature();
  }

  function renderHeader() {
    const user = state.me;
    const authButton = $("#header-auth");
    const profileButton = $("#header-profile");
    if (!authButton || !profileButton) return;
    authButton.hidden = Boolean(user);
    profileButton.hidden = !user;
    if (!user) {
      profileButton.innerHTML = "";
      return;
    }
    const source = profileDirty && profileDraft
      ? { ...user, avatar: profileDraft.avatar, avatarUrl: profileDraft.avatarUrl }
      : user;
    profileButton.className = `avatar-button ${AVATAR_CLASS[source.avatar] || AVATAR_CLASS.lilac}`;
    profileButton.innerHTML = source.avatarUrl
      ? `<img class="avatar-photo" src="${escapeHtml(source.avatarUrl)}" alt="" />`
      : escapeHtml((user.nickname || "У").slice(0, 1).toUpperCase());
  }

  function renderHome() {
    const homePeople = state.participants
      .map((participant) => findUser(participant.userId))
      .filter(Boolean);
    const homeStack = $("#home-avatar-stack");
    if (homeStack) {
      const visiblePeople = homePeople.slice(0, 4);
      homeStack.innerHTML = visiblePeople.length
        ? visiblePeople.map((user) => `<span class="mini-avatar ${AVATAR_CLASS[user.avatar] || AVATAR_CLASS.lilac}">${user.avatarUrl ? `<img class="avatar-photo" src="${escapeHtml(user.avatarUrl)}" alt="" />` : escapeHtml((user.nickname || "У").slice(0, 1).toUpperCase())}</span>`).join("")
        : `<span class="mini-avatar avatar-lilac">✦</span>`;
      if (homePeople.length > 4) {
        homeStack.insertAdjacentHTML("beforeend", `<span class="mini-avatar avatar-green">+${homePeople.length - 4}</span>`);
      }
    }

    const trust = $("#home-trust-text");
    if (trust) {
      trust.innerHTML = homePeople.length
        ? `Уже готово к встрече <strong>${participantLabel(homePeople.length)}</strong>`
        : "Пока никого нет — станьте первым";
    }

    const actions = $("#hero-actions");
    if (!actions) return;
    const isParticipant = Boolean(currentParticipant());
    const arrow = `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>`;

    if (!state.me) {
      actions.innerHTML = `
        <button class="button button-primary button-large" data-action="open-auth" type="button">
          <span>Присоединиться</span>${arrow}
        </button>
        <button class="button button-link" data-view-target="rules" type="button">Посмотреть правила <span>↗</span></button>`;
    } else if (state.drawStarted || isParticipant) {
      actions.innerHTML = `
        <button class="button button-primary button-large" data-view-target="lobby" type="button">
          <span>Открыть лобби</span>${arrow}
        </button>
        <button class="button button-link" data-view-target="profile" type="button">Мой профиль <span>↗</span></button>`;
    } else {
      actions.innerHTML = `
        <button class="button button-primary button-large" data-action="join-lobby" type="button">
          <span>Участвовать в игре «Тайные Санта»</span>${arrow}
        </button>
        <button class="button button-link" data-view-target="profile" type="button">Мой профиль <span>↗</span></button>`;
    }
  }

  function renderLobby() {
    const user = state.me;
    const participants = state.participants;
    const count = participants.length;
    $("#participant-count").textContent = count;
    $("#empty-lobby").hidden = count !== 0;
    $("#participant-list").hidden = count === 0;
    const canManage = Boolean(user?.isOrganizer) && !state.drawStarted;
    const canViewWishes = Boolean(user?.isOrganizer);

    $("#participant-list").innerHTML = participants.map((participant) => {
      const participantUser = findUser(participant.userId);
      if (!participantUser) return "";
      const isCurrent = participant.userId === user?.id;
      const removeButton = canManage && !isCurrent
        ? `<button class="participant-remove" data-remove-participant="${escapeHtml(participant.userId)}" type="button" aria-label="Удалить участника ${escapeHtml(participantUser.nickname)}" title="Удалить из лобби">×</button>`
        : "";
      const viewWishButton = canViewWishes
        ? `<button class="participant-view-wish" data-view-wish="${escapeHtml(participant.userId)}" type="button" aria-label="Посмотреть пожелание ${escapeHtml(participantUser.nickname)}" title="Посмотреть пожелание">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12s3.4-6 9.5-6 9.5 6 9.5 6-3.4 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.6"/></svg>
          </button>`
        : "";
      const statusText = participant.wishFilled ? "Желание заполнено" : "Желание ещё не заполнено";
      return `<div class="participant-row">
        <div class="participant-info">
          ${avatarMarkup(participantUser)}
          <div>${nicknameMarkup(participantUser, "span", "participant-name")}${isCurrent ? '<span class="participant-you">вы</span>' : ""}
          <small class="participant-status"><span class="status-dot"></span>${statusText}</small></div>
        </div>
        <div class="participant-meta"><span class="participant-date">${participant.joinedAt ? `с ${formatDate(participant.joinedAt)}` : ""}</span>${viewWishButton}${removeButton}</div>
      </div>`;
    }).join("");

    const drawState = $("#draw-state");
    drawState.textContent = state.drawStarted ? "Розыгрыш проведён" : count ? "Лобби открыто" : "Ожидаем участников";
    drawState.style.color = state.drawStarted ? "var(--green)" : "";
    drawState.style.borderColor = state.drawStarted ? "rgba(153, 215, 189, .22)" : "";

    const isParticipant = Boolean(currentParticipant());
    const joinButton = $("#join-button");
    const leaveButton = $("#leave-button");
    if (state.drawStarted) {
      joinButton.hidden = true;
      leaveButton.hidden = true;
    } else if (!state.me) {
      joinButton.hidden = false;
      joinButton.disabled = false;
      leaveButton.hidden = true;
    } else if (isParticipant) {
      joinButton.hidden = true;
      leaveButton.hidden = false;
    } else {
      joinButton.hidden = false;
      joinButton.disabled = false;
      leaveButton.hidden = true;
    }

    $("#organizer-card").hidden = !user?.isOrganizer;
    if (user?.isOrganizer) renderOrganizerCard();
    renderResult();
  }

  function renderWishForm(force = false) {
    const participant = currentParticipant();
    const form = $("#wish-form");
    const locked = $("#locked-wish");
    const saveState = $("#wish-save-state");

    if (!participant) {
      form.hidden = true;
      locked.hidden = false;
      const title = $("#locked-wish-title");
      const text = $("#locked-wish-text");
      if (!state.me) {
        title.textContent = "Войдите в профиль";
        text.textContent = "После входа вы сможете присоединиться к лобби и оставить пожелание.";
      } else if (state.drawStarted) {
        title.textContent = "Вы не участвовали в этом розыгрыше";
        text.textContent = "Розыгрыш уже проведён. Дождитесь следующего сезона или попросите организатора сбросить его.";
      } else {
        title.textContent = "Сначала присоединитесь к лобби";
        text.textContent = "Нажмите «Участвовать», чтобы открыть форму пожеланий.";
      }
      if (wishDirty) wishDirty = false;
      return;
    }

    form.hidden = false;
    locked.hidden = true;
    const userId = state.me?.id || "";
    if (wishDraftUserId !== userId) {
      wishDirty = false;
      wishSaved = false;
      wishDraftUserId = userId;
    }
    if (wishDirty && !force) return;

    const wish = participant.wish || {};
    $("#wish-text").value = wish.text || "";
    $("#wish-links").value = Array.isArray(wish.links) ? wish.links.join("\n") : "";
    $("#wish-notes").value = wish.notes || "";
    if (saveState) {
      saveState.textContent = wishSaved ? "Сохранено на сервере" : "Сохраняется на сервере";
    }
  }

  function renderResult() {
    const participant = currentParticipant();
    const resultCopy = $("#result-copy");
    const resultPerson = $("#result-person");
    if (!resultCopy || !resultPerson) return;

    const receiverId = state.me && state.drawStarted ? state.assignments[state.me.id] : "";
    const receiver = receiverId ? findUser(receiverId) : null;

    if (!state.me) {
      resultCopy.textContent = "Войдите в профиль, чтобы увидеть свой результат после розыгрыша.";
      resultPerson.hidden = true;
      resultPerson.innerHTML = "";
      return;
    }
    if (!state.drawStarted) {
      resultCopy.textContent = "Организатор ещё не запустил розыгрыш. Ваш получатель появится здесь.";
      resultPerson.hidden = true;
      resultPerson.innerHTML = "";
      return;
    }
    if (!participant || !receiver) {
      resultCopy.textContent = "Вы не участвовали в этом розыгрыше.";
      resultPerson.hidden = true;
      resultPerson.innerHTML = "";
      return;
    }

    resultCopy.textContent = "Ваш Секретный Санта получатель уже ждёт маленький сюрприз.";
    const receiverParticipant = state.participants.find((person) => person.userId === receiver.id);
    const wish = receiverParticipant?.wish;
    const hasWish = Boolean(wish && (wish.text || (Array.isArray(wish.links) && wish.links.length) || wish.notes));
    let wishMarkup = "";
    if (hasWish) {
      const links = Array.isArray(wish.links) && wish.links.length
        ? `<ul>${wish.links.map((link) => `<li><a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">${escapeHtml(link)}</a></li>`).join("")}</ul>`
        : "";
      wishMarkup = `<div class="result-wish">
        <h4>Пожелание получателя</h4>
        ${wish.text ? `<p>${escapeHtml(wish.text)}</p>` : ""}
        ${links}
        ${wish.notes ? `<p class="wish-note">${escapeHtml(wish.notes)}</p>` : ""}
      </div>`;
    }
    resultPerson.hidden = false;
    resultPerson.innerHTML = `<div class="participant-info">${avatarMarkup(receiver)}<div>${nicknameMarkup(receiver, "strong")}<small>${hasWish ? "Пожелание открыто только вам" : "Получатель пока не заполнил пожелание"}</small></div></div>${wishMarkup}`;
  }

  function renderOrganizerCard() {
    const card = $("#organizer-card");
    if (!state.me?.isOrganizer) {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    const count = state.participants.length;
    const drawButton = state.drawStarted
      ? `<button class="button button-ghost button-wide" data-organizer-action="reset-draw" type="button">Сбросить розыгрыш</button>`
      : `<button class="button button-primary button-wide" data-organizer-action="draw" type="button" ${count < 2 ? "disabled" : ""}>Начать разыгровку</button>`;
    const hint = state.drawStarted
      ? "Розыгрыш проведён. Пары зафиксированы, кнопки участия скрыты у всех."
      : count < 2
        ? `Нужно минимум два участника. Сейчас в лобби: ${count}.`
        : `В лобби ${participantLabel(count)}. После старта пары и кнопки участия зафиксируются.`;
    const results = state.drawStarted
      ? `<div class="organizer-results"><h4>Результаты (видны только организатору)</h4>${state.participants.map((person) => {
        const from = findUser(person.userId);
        const to = findUser(state.assignments[person.userId]);
        return from && to ? `<div class="result-row"><span>${escapeHtml(from.nickname)}</span><strong>→ ${escapeHtml(to.nickname)}</strong></div>` : "";
      }).join("")}</div>`
      : "";
    card.innerHTML = `<span class="panel-kicker">Режим организатора</span>
      <h3>Управление сезоном</h3>
      <p>${hint}</p>
      <div class="organizer-actions">${drawButton}</div>${results}`;
  }

  function renderProfile(force = false) {
    const card = $("#profile-card");
    const user = state.me;
    if (!user) {
      profileDirty = false;
      profileDraft = null;
      card.innerHTML = `<div class="empty-lobby"><div class="empty-icon">⌁</div><h3>Профиль ещё не создан</h3><p>Войдите, чтобы открыть личные данные.</p></div>`;
      return;
    }
    if (profileDirty && !force) return;

    const draft = ensureProfileDraft();
    const nicknameStyle = draft.nicknameStyle;
    const previewUser = {
      ...user,
      nickname: draft.nickname || user.nickname,
      avatar: draft.avatar,
      avatarUrl: draft.avatarUrl,
      nicknameStyle
    };
    const avatarFileLabel = draft.avatarUrl ? "Заменить загруженную аватарку" : "Загрузить свою аватарку";
    const fontOptions = NICKNAME_FONT_GROUPS.map((group) => `<optgroup label="${group.label}">${group.keys.map((key) => `<option value="${key}" ${nicknameStyle.font === key ? "selected" : ""}>${NICKNAME_FONTS[key]}</option>`).join("")}</optgroup>`).join("");

    card.innerHTML = `<div class="profile-identity">${avatarMarkup(previewUser, true)}<div>${nicknameMarkup(previewUser, "h2")}<p>${escapeHtml(user.email || "Discord-аккаунт")} · ${user.isOrganizer ? "организатор" : "участник"}</p></div></div>
      <form class="profile-form" id="profile-form">
        <div class="field-group"><label class="field-label" for="profile-nickname">Никнейм</label><input class="text-input" id="profile-nickname" maxlength="24" value="${escapeHtml(draft.nickname)}" required /></div>
        <div class="field-group"><span class="field-label">Аватар</span><div class="avatar-options profile-avatar-options">${Object.keys(AVATAR_LETTERS).map((avatar) => `<button class="avatar-option ${AVATAR_CLASS[avatar]} ${draft.avatar === avatar && !draft.avatarUrl ? "is-selected" : ""}" data-profile-avatar="${avatar}" type="button">${AVATAR_LETTERS[avatar]}</button>`).join("")}</div>
          <label class="file-picker profile-file-picker" for="profile-avatar-file"><span class="file-picker-icon">↑</span><span><strong>${avatarFileLabel}</strong><small>PNG, JPG или WebP · до 2 МБ · затем можно настроить кадр</small></span><input id="profile-avatar-file" type="file" accept="image/png,image/jpeg,image/webp" /></label>
        </div>
        <div class="field-group nickname-settings"><span class="field-label">Оформление никнейма</span><div class="nickname-settings-grid">
          <label><span>Цвет</span><select id="profile-nickname-color">${Object.entries(NICKNAME_COLORS).map(([value, label]) => `<option value="${value}" ${nicknameStyle.color === value ? "selected" : ""}>${label}</option>`).join("")}</select></label>
          <label><span>Шрифт</span><select id="profile-nickname-font">${fontOptions}</select></label>
          <label class="color-field"><span>Свой цвет</span><input id="profile-nickname-custom-color" type="color" value="${sanitizeHexColor(nicknameStyle.customColor) || "#c7b1ff"}" /></label>
        </div><div class="nickname-preview" id="nickname-preview">${nicknameMarkup(previewUser, "strong")}</div></div>
        <p class="profile-hint">Стиль отображается в лобби и в вашем результате. Шрифты загружены локально — внешние CDN не нужны.</p>
        <button class="button button-primary" type="submit">Сохранить профиль</button>
      </form>`;
  }

  function getRulesForRender() {
    const source = rulesDirty && Array.isArray(rulesDraft)
      ? rulesDraft
      : (Array.isArray(state.rules) && state.rules.length ? state.rules : RULES_CONTENT);
    return source
      .filter((category) => category && typeof category === "object")
      .map((category) => ({
        title: String(category.title || "").trim(),
        items: Array.isArray(category.items) ? category.items.map((item) => String(item || "").trim()).filter(Boolean) : []
      }))
      .filter((category) => category.title || category.items.length);
  }

  function rulesDisplayMarkup(categories) {
    if (!categories.length) {
      return `<div class="rules-empty-state"><div class="rules-mark"><span>✦</span></div><span class="panel-kicker">Раздел готов</span><h2>Правила появятся позже</h2><p>Организатор сможет добавить сюда условия, сроки и детали подарков.</p><span class="rules-line"></span></div>`;
    }
    return `<div class="rules-grid">${categories.map((category, index) => `
      <article class="rule-category">
        <span class="rule-index">${String(index + 1).padStart(2, "0")}</span>
        <h2>${escapeHtml(category.title || "Раздел правил")}</h2>
        <ul>${category.items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>
      </article>`).join("")}</div>`;
  }

  function rulesEditorMarkup(categories) {
    if (!state.me?.isOrganizer) return "";
    const editorCategories = categories.length ? categories : [{ title: "", items: [""] }];
    return `<section class="rules-editor">
      <div class="rules-editor-heading">
        <div>
          <span class="panel-kicker">Только для организатора</span>
          <h2>Изменить правила сезона</h2>
          <p>Заголовок раздела и пункты внутри него. Каждый пункт вводится с новой строки.</p>
        </div>
        <span class="rules-lock">видно всем после сохранения</span>
      </div>
      <form id="rules-form">
        <div class="rules-editor-list">${editorCategories.map((category, index) => `
          <div class="rules-edit-category" data-rule-category="${index}">
            <div class="rules-edit-topline">
              <label class="field-label" for="rule-title-${index}">Раздел ${index + 1}</label>
              <button class="rules-remove-category" data-remove-rule-category="${index}" type="button" title="Удалить раздел" aria-label="Удалить раздел">×</button>
            </div>
            <input class="text-input rule-title-input" id="rule-title-${index}" value="${escapeHtml(category.title)}" maxlength="80" placeholder="Например: Желания" />
            <textarea class="rule-items-input" rows="5" maxlength="2400" placeholder="Один пункт на строку">${escapeHtml(category.items.join("\n"))}</textarea>
          </div>`).join("")}</div>
        <div class="rules-editor-actions">
          <button class="button button-ghost button-small" data-add-rule-category type="button">+ Добавить раздел</button>
          <button class="button button-primary button-small" type="submit">Сохранить правила</button>
        </div>
      </form>
    </section>`;
  }

  function renderRules() {
    const container = $("#rules-content");
    if (!container) return;
    const categories = getRulesForRender();
    container.innerHTML = `${rulesDisplayMarkup(categories)}${rulesEditorMarkup(categories)}`;
  }

  function readRulesFromDom() {
    return $$(".rules-edit-category").map((category) => ({
      title: $(".rule-title-input", category)?.value.trim() || "",
      items: ($(".rule-items-input", category)?.value || "")
        .split("\n")
        .map((item) => item.trim())
        .filter(Boolean)
    }));
  }

  function markRulesDirty() {
    rulesDraft = readRulesFromDom();
    rulesDirty = true;
  }

  function addRuleCategory() {
    rulesDraft = readRulesFromDom();
    rulesDraft.push({ title: "", items: [""] });
    rulesDirty = true;
    renderRules();
  }

  function removeRuleCategory(index) {
    rulesDraft = readRulesFromDom();
    rulesDraft.splice(Number(index), 1);
    rulesDirty = true;
    renderRules();
  }

  async function saveRules(event) {
    event.preventDefault();
    if (!state.me?.isOrganizer) return;
    const rules = readRulesFromDom().map((category) => ({
      title: category.title.slice(0, 80),
      items: category.items.map((item) => item.slice(0, 360)).slice(0, 16)
    })).filter((category) => category.title && category.items.length);
    if (!rules.length) {
      showToast("Добавьте хотя бы один раздел с одним пунктом.");
      return;
    }
    const submit = $("#rules-form button[type='submit']");
    if (submit) {
      submit.disabled = true;
      submit.textContent = "Сохраняем…";
    }
    try {
      const data = await apiFetch("/api/rules", { method: "POST", body: JSON.stringify({ rules }) });
      rulesDirty = false;
      rulesDraft = null;
      applyServerState(data);
      render();
      showToast("Правила обновлены для всех участников.");
    } catch (error) {
      handleApiError(error);
    } finally {
      if (submit) {
        submit.disabled = false;
        submit.textContent = "Сохранить правила";
      }
    }
  }

  /* ---------- Действия ---------- */

  function setView(view) {
    if (!["home", "rules", "lobby", "profile"].includes(view)) return;
    if (!["home", "rules"].includes(view) && !state.me) {
      openAuth("login");
      return;
    }
    state.activeView = view;
    render();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function handleSessionExpired() {
    clearToken();
    resetDrafts();
    state.me = null;
    state.activeView = "home";
    showToast("Сессия истекла. Войдите снова.");
    refreshState({ silent: true });
  }

  function handleApiError(error) {
    if (error?.status === 401 && error.code === "SESSION_EXPIRED") {
      handleSessionExpired();
      return;
    }
    showToast(error?.message || "Не удалось выполнить действие.");
    if (error?.status === 409 && error.code === "DRAW_STARTED") refreshState({ silent: true });
  }

  async function refreshState({ silent = false } = {}) {
    if (refreshInFlight) return;
    refreshInFlight = true;
    try {
      const data = await apiFetch("/api/state");
      applyServerState(data);
      setConnectionState(true);
      if (renderSignature() !== lastRenderSignature) render();
    } catch (error) {
      if (error?.status === 401 && error.code === "SESSION_EXPIRED") {
        clearToken();
        resetDrafts();
        state.me = null;
        try {
          const publicState = await apiFetch("/api/state");
          applyServerState(publicState);
          setConnectionState(true);
          render();
        } catch {
          setConnectionState(false);
        }
        showToast("Сессия истекла. Войдите снова.");
        return;
      }
      setConnectionState(false);
      if (!silent) showToast(error?.message || "Нет связи с сервером.");
    } finally {
      refreshInFlight = false;
    }
  }

  async function joinLobby() {
    if (!state.me) {
      openAuth("login");
      return;
    }
    if (state.drawStarted) {
      showToast("Розыгрыш уже начался — присоединиться нельзя.");
      return;
    }
    try {
      const data = await apiFetch("/api/join", { method: "POST" });
      applyServerState(data);
      state.activeView = "lobby";
      wishDirty = false;
      wishSaved = false;
      render();
      showToast("Вы в лобби. Оставьте своё пожелание ниже.");
    } catch (error) {
      handleApiError(error);
    }
  }

  async function leaveLobby() {
    try {
      const data = await apiFetch("/api/leave", { method: "POST" });
      applyServerState(data);
      wishDirty = false;
      wishSaved = false;
      render();
      showToast("Вы вышли из лобби. Пожелание больше не участвует в розыгрыше.");
    } catch (error) {
      handleApiError(error);
    }
  }

  async function removeParticipant(userId) {
    if (!userId) return;
    try {
      const data = await apiFetch("/api/remove-participant", {
        method: "POST",
        body: JSON.stringify({ userId })
      });
      applyServerState(data);
      render();
      showToast("Участник удалён из лобби.");
    } catch (error) {
      handleApiError(error);
    }
  }

  function closeWishView() {
    const modal = $("#wish-view-modal");
    if (!modal) return;
    modal.hidden = true;
    if ($("#auth-modal").hidden && $("#avatar-crop-modal").hidden) document.body.style.overflow = "";
  }

  function openWishView(userId) {
    if (!state.me?.isOrganizer) return;
    const user = findUser(userId);
    const participant = state.participants.find((item) => item.userId === userId);
    const modal = $("#wish-view-modal");
    const content = $("#wish-view-content");
    const title = $("#wish-view-title");
    const subtitle = $("#wish-view-subtitle");
    if (!user || !participant || !modal || !content) return;

    const wish = participant.wish || {};
    const links = Array.isArray(wish.links) ? wish.links.filter(Boolean) : [];
    const hasContent = Boolean(String(wish.text || "").trim() || links.length || String(wish.notes || "").trim());
    title.textContent = `Пожелание: ${user.nickname || "участник"}`;
    subtitle.textContent = hasContent ? "Полная информация видна только организатору." : "Участник пока ничего не заполнил.";
    content.innerHTML = hasContent
      ? `<div class="wish-view-person">${avatarMarkup(user)}<div>${nicknameMarkup(user, "strong", "wish-view-name")}<span>${participant.wishFilled ? "Пожелание заполнено" : "Пока пусто"}</span></div></div>
        <div class="wish-view-sections">
          <div class="wish-view-section"><span>Главное желание</span><p>${wish.text ? escapeHtml(wish.text) : "Не указано"}</p></div>
          <div class="wish-view-section"><span>Ссылки</span>${links.length ? `<ul>${links.map((link) => `<li><a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">${escapeHtml(link)}</a></li>`).join("")}</ul>` : "<p>Ссылок нет</p>"}</div>
          <div class="wish-view-section"><span>Дополнительные заметки</span><p>${wish.notes ? escapeHtml(wish.notes) : "Не указаны"}</p></div>
        </div>`
      : `<div class="wish-view-empty"><div class="empty-icon">⌁</div><h3>Пожелание ещё не заполнено</h3><p>Участник сможет добавить его в лобби.</p></div>`;
    modal.hidden = false;
    document.body.style.overflow = "hidden";
  }

  async function saveWish(event) {
    event.preventDefault();
    if (!state.me || !currentParticipant()) return;
    const submit = $("#wish-form button[type='submit']");
    const payload = {
      text: $("#wish-text").value.trim(),
      links: $("#wish-links").value.split("\n").map((line) => line.trim()).filter(Boolean),
      notes: $("#wish-notes").value.trim()
    };
    if (submit) {
      submit.disabled = true;
      submit.textContent = "Сохраняем…";
    }
    try {
      const data = await apiFetch("/api/wish", { method: "POST", body: JSON.stringify(payload) });
      wishDirty = false;
      wishSaved = true;
      applyServerState(data);
      render({ forceWish: true });
      showToast("Пожелание сохранено.");
    } catch (error) {
      handleApiError(error);
    } finally {
      if (submit) {
        submit.disabled = false;
        submit.textContent = "Сохранить пожелание";
      }
    }
  }

  async function updateProfile(event) {
    event.preventDefault();
    if (!state.me) return;
    const draft = syncProfileDraftFromDom();
    if (!draft) return;
    if (!draft.nickname) {
      showToast("Укажите никнейм.");
      return;
    }
    const submit = $("#profile-form button[type='submit']");
    if (submit) {
      submit.disabled = true;
      submit.textContent = "Сохраняем…";
    }
    try {
      const data = await apiFetch("/api/profile", {
        method: "POST",
        body: JSON.stringify({
          nickname: draft.nickname,
          avatar: draft.avatar,
          avatarUrl: draft.avatarUrl,
          nicknameStyle: draft.nicknameStyle
        })
      });
      profileDirty = false;
      profileDraft = null;
      applyServerState(data);
      render({ forceProfile: true });
      showToast("Профиль обновлён.");
    } catch (error) {
      handleApiError(error);
      if (submit) {
        submit.disabled = false;
        submit.textContent = "Сохранить профиль";
      }
    }
  }

  async function runDraw() {
    try {
      const data = await apiFetch("/api/draw", { method: "POST" });
      applyServerState(data);
      render();
      showToast("Розыгрыш завершён. Результаты видны по ролям.");
    } catch (error) {
      handleApiError(error);
    }
  }

  async function resetDraw() {
    try {
      const data = await apiFetch("/api/reset-draw", { method: "POST" });
      applyServerState(data);
      render();
      showToast("Розыгрыш сброшен. Кнопки участия снова доступны.");
    } catch (error) {
      handleApiError(error);
    }
  }

  async function logout() {
    try {
      await apiFetch("/api/logout", { method: "POST" });
    } catch {
      /* даже если сервер недоступен, локальный токен очищаем */
    }
    clearToken();
    resetDrafts();
    state.me = null;
    state.activeView = "home";
    render({ forceProfile: true, forceWish: true });
    await refreshState({ silent: true });
    showToast("Вы вышли из профиля.");
  }

  async function handleAuthSubmit(event) {
    event.preventDefault();
    if (authSubmitting) return;
    const email = $("#auth-email").value.trim().toLowerCase();
    const password = $("#auth-password").value;
    const submit = $("#auth-submit");
    const currentMode = authMode;
    authSubmitting = true;
    submit.disabled = true;
    submit.textContent = currentMode === "login" ? "Входим…" : "Создаём профиль…";
    try {
      let data;
      if (currentMode === "login") {
        data = await apiFetch("/api/login", { method: "POST", body: JSON.stringify({ email, password }) });
      } else {
        const nickname = $("#auth-nickname").value.trim();
        if (!nickname) throw new Error("Укажите никнейм.");
        const claimCode = $("#auth-claim-code")?.value.trim() || "";
        data = await apiFetch("/api/register", {
          method: "POST",
          body: JSON.stringify({
            email,
            password,
            nickname,
            avatar: selectedAvatar,
            avatarUrl: selectedAvatarUrl,
            nicknameStyle: { color: "lilac", font: "clean", customColor: "#c7b1ff" },
            ...(claimCode ? { claimCode } : {})
          })
        });
      }
      setToken(data.token);
      resetDrafts();
      applyServerState(data.state);
      selectedAvatarUrl = "";
      selectedAvatar = "lilac";
      $$(".avatar-option[data-avatar]").forEach((button) => button.classList.toggle("is-selected", button.dataset.avatar === selectedAvatar));
      updateAuthAvatarPreview();
      $("#auth-form").reset();
      closeAuth();
      state.activeView = "home";
      render({ forceProfile: true, forceWish: true });
      showToast(currentMode === "login"
        ? `С возвращением, ${state.me?.nickname || "друг"}!`
        : `Профиль создан. Добро пожаловать, ${state.me?.nickname || "друг"}!`);
    } catch (error) {
      if (error?.status === 401 && error.code === "SESSION_EXPIRED") handleSessionExpired();
      else showToast(error?.message || "Не удалось войти.");
    } finally {
      authSubmitting = false;
      submit.disabled = false;
      submit.textContent = authMode === "register" ? "Создать профиль" : "Войти";
    }
  }

  /* ---------- Discord OAuth2 (PKCE) ---------- */

  function randomString(length = 48) {
    const bytes = new Uint8Array(length);
    crypto.getRandomValues(bytes);
    return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  function base64Url(buffer) {
    return btoa(String.fromCharCode(...new Uint8Array(buffer)))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  }

  async function discordChallenge(verifier) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    return base64Url(digest);
  }

  function discordRedirectUri() {
    const configured = SITE_CONFIG.discord.redirectUri;
    const local = ["localhost", "127.0.0.1"].includes(window.location.hostname);
    if (local) return `${window.location.origin}${window.location.pathname}`;
    const path = window.location.pathname.replace(/index\.html$/i, "");
    const current = `${window.location.origin}${path.endsWith("/") ? path : `${path}/`}`;
    if (configured) {
      try {
        const target = new URL(configured);
        const here = new URL(current);
        if (target.origin === here.origin && target.pathname.replace(/index\.html$/i, "") === here.pathname) {
          return configured;
        }
      } catch {
        /* некорректный URL в конфиге — используем адрес страницы */
      }
    }
    return current;
  }

  function updateDiscordSetupHint() {
    const uriNode = $("#discord-redirect-uri");
    const clientNode = $("#discord-client-id");
    if (uriNode) uriNode.textContent = discordRedirectUri();
    if (clientNode) clientNode.textContent = SITE_CONFIG.discord.clientId || "не задан";
  }

  async function copyDiscordRedirect() {
    const uri = discordRedirectUri();
    try {
      await navigator.clipboard.writeText(uri);
      showToast("Redirect URI скопирован.");
    } catch {
      const range = document.createRange();
      const node = $("#discord-redirect-uri");
      if (node) {
        range.selectNodeContents(node);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      }
      showToast("Выделил адрес — нажмите Ctrl+C или скопируйте вручную.");
    }
  }

  function setDiscordButtonState() {
    const button = $("#discord-button");
    if (!button) return;
    const configured = Boolean(SITE_CONFIG.discord.clientId);
    button.classList.toggle("is-configured", configured);
    button.setAttribute("aria-label", configured ? "Войти через Discord" : "Discord не настроен");
    const badge = $(".oauth-badge", button);
    if (badge) badge.textContent = configured ? "PKCE" : "настройка";
    updateDiscordSetupHint();
  }

  async function startDiscordAuth() {
    const discord = SITE_CONFIG.discord;
    if (!discord.clientId) {
      showToast("Вход через Discord не настроен: укажите clientId в SITE_CONFIG.");
      return;
    }
    if (discordBusy) return;
    discordBusy = true;
    try {
      const stateToken = randomString(32);
      const verifier = randomString(64);
      const challenge = await discordChallenge(verifier);
      const redirectUri = discordRedirectUri();
      sessionStorage.setItem(DISCORD_AUTH_KEY, JSON.stringify({ state: stateToken, verifier, redirectUri }));
      const params = new URLSearchParams({
        client_id: discord.clientId,
        response_type: "code",
        redirect_uri: redirectUri,
        scope: discord.scope || "identify email",
        state: stateToken,
        code_challenge: challenge,
        code_challenge_method: "S256"
      });
      window.location.assign(`https://discord.com/oauth2/authorize?${params.toString()}`);
    } catch {
      discordBusy = false;
      showToast("Не удалось подготовить вход через Discord. Проверьте, что сайт открыт по HTTPS.");
    }
  }

  async function handleDiscordRedirect() {
    const params = new URLSearchParams(window.location.search);
    const code = params.get("code");
    const error = params.get("error");
    if (!code && !error) return false;

    let saved = null;
    try {
      saved = JSON.parse(sessionStorage.getItem(DISCORD_AUTH_KEY) || "null");
    } catch {
      saved = null;
    }
    sessionStorage.removeItem(DISCORD_AUTH_KEY);
    window.history.replaceState({}, document.title, window.location.pathname);

    if (error) {
      showToast("Вход через Discord отменён.");
      return true;
    }
    if (!saved || saved.state !== params.get("state") || (params.get("iss") && params.get("iss") !== "https://discord.com")) {
      showToast("Не удалось проверить ответ Discord. Начните вход заново.");
      return true;
    }

    try {
      const data = await apiFetch("/api/auth/discord", {
        method: "POST",
        body: JSON.stringify({
          code,
          codeVerifier: saved.verifier,
          redirectUri: saved.redirectUri || discordRedirectUri()
        })
      });
      setToken(data.token);
      resetDrafts();
      applyServerState(data.state);
      state.activeView = "home";
      closeAuth();
      render({ forceProfile: true, forceWish: true });
      showToast(`Вход выполнен через Discord, ${state.me?.nickname || "друг"}!`);
    } catch (err) {
      showToast(err?.message || "Discord не завершил вход. Проверьте redirect URI в Discord Developer Portal.");
    }
    return true;
  }

  /* ---------- События ---------- */

  document.addEventListener("click", (event) => {
    const actionTarget = event.target.closest("[data-action]");
    const viewTarget = event.target.closest("[data-view-target]");
    const navTarget = event.target.closest("[data-view]");

    if (actionTarget) {
      const action = actionTarget.dataset.action;
      if (action === "open-auth") openAuth("login");
      if (action === "close-auth") closeAuth();
      if (action === "join-lobby") joinLobby();
      if (action === "close-avatar-crop") closeAvatarCrop();
      if (action === "reset-avatar-crop") resetAvatarCrop();
      if (action === "save-avatar-crop") saveAvatarCrop();
      if (action === "close-wish-view") closeWishView();
    }
    if (viewTarget) setView(viewTarget.dataset.viewTarget);
    if (navTarget) setView(navTarget.dataset.view);

    if (event.target.closest("#header-auth")) openAuth("login");
    if (event.target.closest("#header-profile")) setView("profile");
    if (event.target.closest("#join-button")) joinLobby();
    if (event.target.closest("#leave-button")) leaveLobby();
    if (event.target.closest("#logout-button")) logout();
    if (event.target.closest("#discord-button")) startDiscordAuth();
    if (event.target.closest("#copy-discord-redirect")) copyDiscordRedirect();

    const authTab = event.target.closest(".auth-tab");
    if (authTab) setAuthMode(authTab.dataset.authMode);

    const authAvatar = event.target.closest(".avatar-option[data-avatar]");
    if (authAvatar) {
      selectedAvatar = authAvatar.dataset.avatar;
      selectedAvatarUrl = "";
      $$(".avatar-option[data-avatar]").forEach((button) => button.classList.toggle("is-selected", button.dataset.avatar === selectedAvatar));
      updateAuthAvatarPreview();
    }

    const organizerAction = event.target.closest("[data-organizer-action]");
    if (organizerAction) {
      const action = organizerAction.dataset.organizerAction;
      if (action === "draw") runDraw();
      if (action === "reset-draw") resetDraw();
    }

    const removeButton = event.target.closest("[data-remove-participant]");
    if (removeButton) removeParticipant(removeButton.dataset.removeParticipant);

    const viewWishButton = event.target.closest("[data-view-wish]");
    if (viewWishButton) openWishView(viewWishButton.dataset.viewWish);

    const addRuleButton = event.target.closest("[data-add-rule-category]");
    if (addRuleButton) addRuleCategory();

    const removeRuleButton = event.target.closest("[data-remove-rule-category]");
    if (removeRuleButton) removeRuleCategory(removeRuleButton.dataset.removeRuleCategory);

    const profileAvatar = event.target.closest("[data-profile-avatar]");
    if (profileAvatar) {
      const draft = syncProfileDraftFromDom();
      if (draft) {
        draft.avatar = profileAvatar.dataset.profileAvatar;
        draft.avatarUrl = "";
        profileDirty = true;
        render({ forceProfile: true });
      }
    }
  });

  document.addEventListener("submit", (event) => {
    if (event.target.id === "auth-form") handleAuthSubmit(event);
    if (event.target.id === "wish-form") saveWish(event);
    if (event.target.id === "profile-form") updateProfile(event);
    if (event.target.id === "rules-form") saveRules(event);
  });

  document.addEventListener("input", (event) => {
    if (event.target.closest("#wish-form")) {
      wishDirty = true;
      wishSaved = false;
      const label = $("#wish-save-state");
      if (label) label.textContent = "Есть несохранённые изменения";
      return;
    }
    if (event.target.id === "profile-nickname") {
      const draft = ensureProfileDraft();
      if (draft) draft.nickname = event.target.value.trim();
      profileDirty = true;
      updateNicknamePreview();
    }
    if (event.target.closest("#rules-form")) markRulesDirty();
  });

  document.addEventListener("change", async (event) => {
    if (event.target.id === "auth-avatar-file" || event.target.id === "profile-avatar-file") {
      const target = event.target.id === "auth-avatar-file" ? "auth" : "profile";
      await openAvatarCrop(event.target.files?.[0], target);
      event.target.value = "";
      return;
    }
    if (["profile-nickname-color", "profile-nickname-font", "profile-nickname-custom-color"].includes(event.target.id)) {
      const draft = syncProfileDraftFromDom();
      if (!draft) return;
      profileDirty = true;
      updateNicknamePreview();
    }
  });

  $("#auth-modal").addEventListener("click", (event) => {
    if (event.target.id === "auth-modal") closeAuth();
  });

  $("#avatar-crop-modal").addEventListener("click", (event) => {
    if (event.target.id === "avatar-crop-modal") closeAvatarCrop();
  });

  $("#wish-view-modal").addEventListener("click", (event) => {
    if (event.target.id === "wish-view-modal") closeWishView();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (!$("#avatar-crop-modal").hidden) closeAvatarCrop();
    else if (!$("#wish-view-modal").hidden) closeWishView();
    else if (!$("#auth-modal").hidden) closeAuth();
  });

  const cropCanvas = $("#avatar-crop-canvas");
  cropCanvas.addEventListener("pointerdown", (event) => {
    if (!cropEditor) return;
    cropDrag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, cropX: cropEditor.x, cropY: cropEditor.y };
    cropCanvas.setPointerCapture(event.pointerId);
  });
  cropCanvas.addEventListener("pointermove", (event) => {
    if (!cropDrag || !cropEditor || cropDrag.pointerId !== event.pointerId) return;
    cropEditor.x = cropDrag.cropX + (event.clientX - cropDrag.x) * (CROP_SIZE / cropCanvas.clientWidth);
    cropEditor.y = cropDrag.cropY + (event.clientY - cropDrag.y) * (CROP_SIZE / cropCanvas.clientHeight);
    renderCropCanvas();
  });
  cropCanvas.addEventListener("pointerup", () => { cropDrag = null; });
  cropCanvas.addEventListener("pointercancel", () => { cropDrag = null; });
  $("#avatar-crop-zoom").addEventListener("input", (event) => {
    if (!cropEditor) return;
    cropEditor.zoom = Number(event.target.value);
    renderCropCanvas();
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refreshState({ silent: true });
  });
  window.addEventListener("focus", () => refreshState({ silent: true }));
  window.addEventListener("online", () => refreshState({ silent: true }));

  function startPolling() {
    clearInterval(refreshTimer);
    refreshTimer = setInterval(() => {
      if (document.hidden) return;
      refreshState({ silent: true });
    }, 3500);
  }

  async function init() {
    try {
      localStorage.removeItem(LEGACY_STORAGE_KEY);
    } catch {
      /* localStorage может быть недоступен */
    }
    setDiscordButtonState();
    render();
    await handleDiscordRedirect();
    await refreshState({ silent: false });
    startPolling();
  }

  init();
})();
