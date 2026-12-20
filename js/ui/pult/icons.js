/**
 * ui/pult/icons.js — минималистичные SVG-иконки представления «Пульт».
 *
 * Иконки рисуются одним цветом (currentColor), без эмодзи и без внешних
 * библиотек. Внутренняя разметка SVG статична и не содержит пользовательских
 * строк; данные станций/групп сюда не попадают.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const SVG_NS = "http://www.w3.org/2000/svg";

  /**
   * Иконки командной палитры для «Пульта». Палитра общая (её же используют
   * «Карточки» с прежними значками), поэтому в «Пультах» подменяем значок
   * команды на нейтральную SVG-иконку.
   */
  const COMMAND_ICONS = {
    "view:stations": "library",
    "view:favorites": "star",
    "view:equalizer": "equalizer",
    "view:recordings": "recordings",
    "playback:toggle": "play",
    "playback:stop": "stop",
    "playback:next": "next",
    "playback:prev": "prev",
    "playback:random": "shuffle",
    "playback:mute": "mute",
    "station:add": "plus",
    "search:open": "search",
    "group:create": "folder",
    "health:check": "status",
    "record:toggle": "record",
    "stats:open": "stats",
    "settings:open": "settings",
    "shortcuts:open": "help",
    "ui:theme": "theme",
    "ui:perf-mode": "wave",
    "ui:viz-mode": "wave",
    "ui:pip": "external",
  };

  const ICONS = {
    logo: {
      fill: true,
      body: '<rect x="3" y="6" width="18" height="12" rx="2.5"/><rect x="6" y="9" width="6" height="6" rx="1" fill="#0d1014"/><circle cx="16.5" cy="10.5" r="1.2" fill="#0d1014"/><circle cx="16.5" cy="13.8" r="1.2" fill="#0d1014"/>'
    },
    radio: {
      body: '<rect x="3" y="7" width="18" height="12" rx="2"/><path d="M6 7l9-4"/><circle cx="8" cy="13" r="2.4"/><path d="M14 12h4M14 15h3"/>'
    },
    menu: { body: '<path d="M4 7h16M4 12h16M4 17h16"/>' },
    more: { body: '<circle cx="5" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1" fill="currentColor" stroke="none"/>' },
    close: { body: '<path d="M6 6l12 12M18 6L6 18"/>' },
    plus: { body: '<path d="M12 5v14M5 12h14"/>' },
    minus: { body: '<path d="M5 12h14"/>' },
    check: { body: '<path d="M5 12.5l4.2 4.2L19 7"/>' },
    play: { fill: true, body: '<path d="M8 5.5v13l11-6.5z"/>' },
    pause: { fill: true, body: '<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>' },
    stop: { fill: true, body: '<rect x="6" y="6" width="12" height="12" rx="1.5"/>' },
    prev: { fill: true, body: '<path d="M6 5h2v14H6zM19 5.5v13L9 12z"/>' },
    next: { fill: true, body: '<path d="M16 5h2v14h-2zM5 5.5v13L15 12z"/>' },
    record: { fill: true, body: '<circle cx="12" cy="12" r="5"/>' },
    star: { body: '<path d="M12 3.7l2.55 5.17 5.7.83-4.12 4.02.97 5.68L12 16.73 6.9 19.4l.97-5.68L3.75 9.7l5.7-.83z"/>' },
    starFill: { fill: true, body: '<path d="M12 3.7l2.55 5.17 5.7.83-4.12 4.02.97 5.68L12 16.73 6.9 19.4l.97-5.68L3.75 9.7l5.7-.83z"/>' },
    settings: { body: '<path d="M4 7h10M18 7h2M4 12h4M12 12h8M4 17h12M20 17h0"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="17" r="2"/>' },
    library: { body: '<path d="M4 5h16v14H4zM8 5v14M4 10h4"/>' },
    history: { body: '<path d="M4 12a8 8 0 1 0 2.4-5.7L4 8.5"/><path d="M4 4v4.5h4.5"/><path d="M12 8v4l2.7 1.6"/>' },
    equalizer: { body: '<path d="M7 4v16M12 4v16M17 4v16"/><circle cx="7" cy="9" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="15" r="1.6" fill="currentColor" stroke="none"/><circle cx="17" cy="10" r="1.6" fill="currentColor" stroke="none"/>' },
    recordings: { body: '<path d="M5 4h14v16H5zM8 8h8M8 12h8M8 16h5"/>' },
    stats: { body: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>' },
    search: { body: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>' },
    globe: { body: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.5 3.8 5.4 3.8 8.5s-1.3 6-3.8 8.5M12 3.5C9.5 6 8.2 8.9 8.2 12s1.3 6 3.8 8.5"/>' },
    shuffle: { body: '<path d="M4 7h3c4.5 0 5.5 10 10 10h3M17 4l3 3-3 3M4 17h3c1.3 0 2.4-.5 3.3-1.3M17 14l3 3-3 3M14 9.8C15 8.2 16.1 7 18 7h2"/>' },
    status: { body: '<circle cx="12" cy="12" r="8.5"/><path d="M8 12.2l2.5 2.5L16.5 8.5"/>' },
    info: { body: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 7.7v.1"/>' },
    volume: { body: '<path d="M4 9.5h3l4-3.5v12l-4-3.5H4z"/><path d="M15 8.5a5 5 0 0 1 0 7M17.5 6a8.5 8.5 0 0 1 0 12"/>' },
    mute: { body: '<path d="M4 9.5h3l4-3.5v12l-4-3.5H4z"/><path d="M15 9.5l5 5M20 9.5l-5 5"/>' },
    theme: { body: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M18.7 5.3l-1.6 1.6M6.9 17.1l-1.6 1.6"/>' },
    moon: { fill: true, body: '<path d="M15.5 3.2a8.8 8.8 0 1 0 5.3 15.9A9.5 9.5 0 0 1 15.5 3.2z"/>' },
    half: { body: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v17A8.5 8.5 0 0 0 12 3.5z" fill="currentColor" stroke="none"/>' },
    edit: { body: '<path d="M4 20l4.2-1 10.5-10.5-3.2-3.2L5 15.8zM14 6.3l3.2 3.2"/>' },
    link: { body: '<path d="M9.5 14.5l5-5M7.5 12.5l-1.6 1.6a3.5 3.5 0 0 0 5 5l1.6-1.6M16.5 11.5l1.6-1.6a3.5 3.5 0 0 0-5-5l-1.6 1.6"/>' },
    move: { body: '<path d="M4 12h14M13 7l5 5-5 5"/>' },
    folder: { body: '<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>' },
    timer: { body: '<circle cx="12" cy="13" r="7.5"/><path d="M12 9v4.5l2.7 1.6M9.5 3.5h5M12 3.5v2"/>' },
    archive: { body: '<path d="M4 6.5h16v4H4zM5 10.5h14V19H5zM9 14h6"/>' },
    help: { body: '<circle cx="12" cy="12" r="8.5"/><path d="M9.7 9.3a2.4 2.4 0 1 1 3.8 1.9c-.9.7-1.5 1.1-1.5 2.3M12 16.8v.1"/>' },
    sort: { body: '<path d="M8 5v14M5 8l3-3 3 3M16 19V5M13 16l3 3 3-3"/>' },
    chevronDown: { body: '<path d="M6 9l6 6 6-6"/>' },
    chevronRight: { body: '<path d="M9 6l6 6-6 6"/>' },
    arrowLeft: { body: '<path d="M20 12H6M11 7l-5 5 5 5"/>' },
    export: { body: '<path d="M12 4v11M8 8l4-4 4 4M5 20h14"/>' },
    import: { body: '<path d="M12 15V4M8 11l4 4 4-4M5 20h14"/>' },
    timerOff: { body: '<path d="M4 12a8 8 0 1 1 2.3 5.6M4 17v-5h5"/><path d="M9 9l6 6M15 9l-6 6"/>' },
    external: { body: '<path d="M14 4h6v6M20 4l-9 9M10 5H5v14h14v-5"/>' },
    headphones: { body: '<path d="M4 14v-2a8 8 0 0 1 16 0v2M4 14h3v6H5a1 1 0 0 1-1-1zM20 14h-3v6h2a1 1 0 0 0 1-1z"/>' },
    wave: { body: '<path d="M3 12h2l2-5 3 11 3-14 3 11 2-3h3"/>' },
    image: { body: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><circle cx="8.5" cy="10" r="1.4"/><path d="M4 17l4.5-4.5 3 3 3-3 5.5 5.5"/>' }
  };

  function create(name, size) {
    const spec = ICONS[name] || ICONS.info;
    const svg = document.createElementNS(SVG_NS, "svg");
    const dimension = size || 16;
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", String(dimension));
    svg.setAttribute("height", String(dimension));
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    svg.setAttribute("class", "pult-svg");
    svg.setAttribute("fill", spec.fill ? "currentColor" : "none");
    svg.setAttribute("stroke", spec.fill ? "none" : "currentColor");
    svg.setAttribute("stroke-width", "1.7");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    // Разметка иконок статична и не содержит пользовательских данных.
    svg.innerHTML = spec.body;
    return svg;
  }

  /** Иконка для команды палитры; станции получают общий значок радио. */
  function forCommand(id) {
    const key = String(id || "");
    if (key.indexOf("station:") === 0) return "radio";
    return COMMAND_ICONS[key] || "info";
  }

  /** Заполняет все [data-pult-icon] в поддереве (или во всём документе). */
  function apply(root) {
    const scope = root || document;
    const targets = scope.querySelectorAll("[data-pult-icon]");
    Array.prototype.forEach.call(targets, function (target) {
      const name = target.getAttribute("data-pult-icon");
      target.textContent = "";
      target.appendChild(create(name, Number(target.getAttribute("data-pult-icon-size")) || 16));
    });
  }

  /** Меняет иконку конкретного узла, не теряя data-атрибут. */
  function set(target, name, size) {
    if (!target) return;
    target.textContent = "";
    target.appendChild(create(name, size || Number(target.getAttribute("data-pult-icon-size")) || 16));
    target.setAttribute("data-pult-icon", name);
  }

  MR.pultIcons = {
    create: create,
    apply: apply,
    set: set,
    forCommand: forCommand,
  };
})(window);
