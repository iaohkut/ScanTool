/* ScanTool landing — modern progressive enhancement.
   No dependencies, no network calls, zero unsafe DOM sinks. Everything degrades
   to readable semantic HTML when JavaScript is off. Localised feedback strings
   follow <html lang>. */
(() => {
  "use strict";

  const translations = {
    en: { copy: "Copy", copied: "Copied", copyFail: "Select manually", menu: "Menu" },
    ko: { copy: "복사", copied: "복사됨", copyFail: "직접 선택하세요", menu: "메뉴" },
    "zh-Hans": { copy: "复制", copied: "已复制", copyFail: "请手动选择", menu: "菜单" },
    "zh-Hant": { copy: "複製", copied: "已複製", copyFail: "請手動選取", menu: "選單" },
    ja: { copy: "コピー", copied: "コピーしました", copyFail: "手動で選択してください", menu: "メニュー" },
    es: { copy: "Copiar", copied: "Copiado", copyFail: "Selecciona manualmente", menu: "Menú" }
  };
  const T = translations[document.documentElement.lang] || translations.en;

  /* ---- 1. Responsive Popover Navbar (ResizeObserver + Popover fallback) ---- */
  const header = document.querySelector(".site-header");
  const headerInner = header ? header.querySelector(".site-header__inner") : null;
  const navToggle = header ? header.querySelector(".nav-toggle") : null;
  const navList = document.getElementById("primary-nav");
  const supportsPopover = Object.hasOwn(HTMLElement.prototype, "popover");

  if (header && headerInner && navToggle && navList) {
    let lastHeaderWidth = 0;

    const isNavOpen = () =>
      supportsPopover
        ? navList.matches(":popover-open")
        : navList.classList.contains(":popover-open");

    const closeNavPopover = () => {
      if (header.classList.contains("is-wide")) return;
      if (supportsPopover) {
        if (navList.matches(":popover-open")) navList.hidePopover();
      } else {
        navList.classList.remove(":popover-open");
        navToggle.setAttribute("aria-expanded", "false");
      }
    };

    const syncHeaderLayout = (force) => {
      const currentWidth = header.clientWidth;
      const wasWide = header.classList.contains("is-wide");
      if (!force && !wasWide && currentWidth <= lastHeaderWidth) {
        return;
      }
      lastHeaderWidth = currentWidth;

      const wasOpen = !wasWide && isNavOpen();
      header.classList.add("is-measuring");
      header.classList.add("is-wide");
      navList.removeAttribute("popover");
      navList.classList.remove(":popover-open");

      const fitsInline = headerInner.scrollWidth <= headerInner.clientWidth + 1;
      if (fitsInline) {
        navToggle.setAttribute("aria-expanded", "false");
      } else {
        header.classList.remove("is-wide");
        navList.setAttribute("popover", "auto");
        if (wasOpen) {
          if (supportsPopover) {
            try {
              navList.showPopover();
            } catch {
              /* Ignore if already open or detached */
            }
          } else {
            navList.classList.add(":popover-open");
            navToggle.setAttribute("aria-expanded", "true");
          }
        }
      }

      requestAnimationFrame(() => {
        header.classList.remove("is-measuring");
      });
    };

    syncHeaderLayout(true);

    if ("ResizeObserver" in window) {
      const ro = new ResizeObserver(() => syncHeaderLayout(false));
      ro.observe(header);
      ro.observe(navList);
    } else {
      window.addEventListener("resize", () => syncHeaderLayout(true), { passive: true });
    }

    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => syncHeaderLayout(true));
    }

    if (supportsPopover) {
      navList.addEventListener("toggle", (event) => {
        navToggle.setAttribute("aria-expanded", event.newState === "open" ? "true" : "false");
      });
    } else {
      navToggle.addEventListener("click", () => {
        if (header.classList.contains("is-wide")) return;
        const open = navList.classList.toggle(":popover-open");
        navToggle.setAttribute("aria-expanded", open ? "true" : "false");
      });
      document.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && isNavOpen()) {
          closeNavPopover();
          navToggle.focus();
        }
      });
      document.addEventListener("click", (event) => {
        if (isNavOpen() && !navList.contains(event.target) && !navToggle.contains(event.target)) {
          closeNavPopover();
        }
      });
    }

    navList.addEventListener("click", (event) => {
      if (event.target.closest("a")) {
        closeNavPopover();
      }
    });
  }

  /* ---- 2. Sticky header scroll-hide fallback (when scroll-state queries are unsupported) ---- */
  if (header && !CSS.supports("container-type", "scroll-state")) {
    let lastY = window.scrollY;
    window.addEventListener(
      "scroll",
      () => {
        const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        const y = Math.max(0, Math.min(window.scrollY, maxY));
        if (y === lastY) return;
        header.classList.toggle("is-hidden", y > lastY && y > header.offsetHeight);
        lastY = y;
      },
      { passive: true }
    );
  }

  /* ---- 3. Language disclosure (<details>) Escape + click-outside polish ---- */
  const langMenu = document.querySelector(".language-menu");
  if (langMenu) {
    const langSummary = langMenu.querySelector("summary");
    langMenu.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && langMenu.open) {
        langMenu.open = false;
        if (langSummary) langSummary.focus();
      }
    });
    document.addEventListener("click", (event) => {
      if (langMenu.open && !langMenu.contains(event.target)) {
        langMenu.open = false;
      }
    });
  }

  /* ---- 4. Scrollspy (native scroll-target-group + IntersectionObserver fallback) ---- */
  const navLinks = navList
    ? Array.from(navList.querySelectorAll('a[href^="#"]'))
    : [];

  if (navLinks.length) {
    const setActiveNavLink = (activeLink) => {
      for (const link of navLinks) {
        const isCurrent = link === activeLink;
        link.classList.toggle("target-current", isCurrent);
        if (isCurrent) {
          link.setAttribute("aria-current", "location");
        } else {
          link.removeAttribute("aria-current");
        }
      }
    };

    if (CSS.supports("scroll-target-group", "auto")) {
      const syncNativeScrollspy = () => {
        const current = navList.querySelector("a:target-current");
        for (const link of navLinks) {
          if (link === current) {
            link.setAttribute("aria-current", "location");
          } else {
            link.removeAttribute("aria-current");
          }
        }
      };
      syncNativeScrollspy();
      document.addEventListener("scrollend", syncNativeScrollspy, { passive: true });
    } else if ("IntersectionObserver" in window) {
      const sections = navLinks
        .map((link) => document.getElementById(link.getAttribute("href").slice(1)))
        .filter(Boolean);

      if (sections.length) {
        const spyObserver = new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (entry.isIntersecting) {
                const match = navLinks.find(
                  (link) => link.getAttribute("href") === `#${entry.target.id}`
                );
                if (match) setActiveNavLink(match);
              }
            }
          },
          { rootMargin: "-35% 0px -55% 0px", threshold: 0 }
        );
        for (const section of sections) spyObserver.observe(section);
      }
    }
  }

  /* ---- 5. ARIA Tablists with hidden="until-found" & beforematch ---- */
  function wireTablist(list) {
    const tabs = Array.from(list.querySelectorAll('[role="tab"]'));
    if (!tabs.length) return;
    const vertical = list.getAttribute("aria-orientation") === "vertical";

    const panelFor = (tab) => {
      const id = tab.getAttribute("aria-controls");
      return id ? document.getElementById(id) : null;
    };

    const select = (tab, moveFocus) => {
      for (const t of tabs) {
        const active = t === tab;
        t.setAttribute("aria-selected", active ? "true" : "false");
        t.tabIndex = active ? 0 : -1;
        const panel = panelFor(t);
        if (!panel) continue;
        if (active) {
          panel.classList.add("is-swapping");
          panel.removeAttribute("hidden");
          panel.tabIndex = 0;
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              panel.classList.remove("is-swapping");
            });
          });
        } else {
          panel.setAttribute("hidden", "until-found");
          panel.removeAttribute("tabindex");
        }
      }

      if (!vertical) {
        try {
          tab.scrollIntoView({ block: "nearest", inline: "nearest", container: "nearest" });
        } catch {
          tab.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
      }

      if (moveFocus) tab.focus();
    };

    tabs.forEach((tab, index) => {
      const panel = panelFor(tab);
      if (panel) {
        // Sync tab state when browser find-in-page reveals a hidden="until-found" panel
        panel.addEventListener("beforematch", () => select(tab, false));
      }

      tab.addEventListener("click", () => select(tab, false));

      tab.addEventListener("keydown", (event) => {
        const next =
          (vertical && event.key === "ArrowDown") ||
          (!vertical && event.key === "ArrowRight");
        const prev =
          (vertical && event.key === "ArrowUp") ||
          (!vertical && event.key === "ArrowLeft");
        let targetIndex = -1;
        if (next) targetIndex = (index + 1) % tabs.length;
        else if (prev) targetIndex = (index - 1 + tabs.length) % tabs.length;
        else if (event.key === "Home") targetIndex = 0;
        else if (event.key === "End") targetIndex = tabs.length - 1;

        if (targetIndex >= 0) {
          event.preventDefault();
          select(tabs[targetIndex], true);
        }
      });
    });
  }

  for (const list of document.querySelectorAll('[role="tablist"]')) {
    wireTablist(list);
  }

  /* ---- 6. Copy Buttons (Invoker Commands + Live Status + Fallback) ---- */
  const copyTimers = new WeakMap();
  let lastLiveMessage = "";

  function legacyCopy(text) {
    const previousFocus = document.activeElement;
    const field = document.createElement("textarea");
    field.value = text;
    field.setAttribute("readonly", "");
    field.style.cssText = "position:fixed;inset-block-start:0;opacity:0;pointer-events:none;";
    document.body.append(field);
    field.select();
    try {
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      field.remove();
      if (previousFocus && typeof previousFocus.focus === "function") {
        previousFocus.focus({ preventScroll: true });
      }
    }
  }

  function reportCopy(button, ok) {
    clearTimeout(copyTimers.get(button));
    button.removeAttribute("data-copied");
    button.removeAttribute("data-failed");

    const label = ok ? T.copied : T.copyFail;
    const textEl = button.querySelector(".copy-btn__text");
    const statusEl = button.parentElement
      ? button.parentElement.querySelector(".code-status")
      : null;

    if (textEl) textEl.textContent = label;
    button.setAttribute("aria-label", label);
    button.setAttribute(ok ? "data-copied" : "data-failed", "true");

    if (statusEl) {
      let liveMsg = label;
      // VoiceOver skips identical consecutive messages; append a non-breaking space when repeated
      if (liveMsg === lastLiveMessage) liveMsg += "\u00A0";
      lastLiveMessage = liveMsg;
      statusEl.textContent = "";
      statusEl.setAttribute("data-state", ok ? "copied" : "failed");
      requestAnimationFrame(() => {
        statusEl.textContent = liveMsg;
      });
    }

    copyTimers.set(
      button,
      window.setTimeout(() => {
        if (textEl) textEl.textContent = T.copy;
        button.setAttribute("aria-label", T.copy);
        button.removeAttribute("data-copied");
        button.removeAttribute("data-failed");
        if (statusEl) {
          statusEl.textContent = "";
          statusEl.removeAttribute("data-state");
        }
      }, 2000)
    );
  }

  async function copyFromTarget(button, target) {
    const value = target ? target.innerText.replace(/\s+$/, "") : "";
    if (!value) return;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(value);
      } else if (!legacyCopy(value)) {
        throw new Error("Copy failed");
      }
      reportCopy(button, true);
    } catch {
      if (legacyCopy(value)) {
        reportCopy(button, true);
      } else {
        reportCopy(button, false);
      }
    }
  }

  for (const btn of document.querySelectorAll(".copy-btn")) {
    const textEl = btn.querySelector(".copy-btn__text");
    if (textEl) textEl.textContent = T.copy;
    btn.setAttribute("aria-label", T.copy);
  }

  // Register only one activation path so a click never copies twice
  if ("CommandEvent" in window) {
    document.addEventListener(
      "command",
      (event) => {
        if (event.command === "--copy" && event.source && event.target) {
          copyFromTarget(event.source, event.target);
        }
      },
      true
    );
  } else {
    document.addEventListener("click", (event) => {
      if (event.defaultPrevented) return;
      const button = event.target.closest('button[command="--copy"], button.copy-btn');
      if (!button) return;
      const forId = button.getAttribute("commandfor");
      const selector = button.getAttribute("data-copy-target");
      const target = forId
        ? document.getElementById(forId)
        : selector
          ? document.querySelector(selector)
          : null;
      if (target) copyFromTarget(button, target);
    });
  }

  /* ---- 7. Native <dialog> Screenshot Lightbox + Top-Layer Fallbacks ---- */
  const lightbox = document.getElementById("shot-lightbox");
  const lightboxTitle = document.getElementById("lightbox-title");
  const lightboxImg = document.getElementById("lightbox-img");
  const lightboxCaption = document.getElementById("lightbox-caption");

  let supportsDisplayTransition;
  function canTransitionDisplay() {
    if (supportsDisplayTransition !== undefined) return supportsDisplayTransition;
    if (!window.CSS?.supports?.("transition-behavior", "allow-discrete") || !document.body) {
      return false;
    }
    const probe = document.createElement("div");
    probe.style.cssText = "transition: display 1s allow-discrete !important; display: block;";
    document.body.appendChild(probe);
    getComputedStyle(probe).display;
    probe.style.display = "none";
    supportsDisplayTransition = getComputedStyle(probe).display === "block";
    probe.remove();
    return supportsDisplayTransition;
  }

  function supportsTopLayerExit() {
    return Boolean(window.CSS?.supports?.("overlay", "auto") && canTransitionDisplay());
  }

  async function closeTopLayer(dialog) {
    if (!dialog.open) return;
    if (!supportsTopLayerExit()) {
      dialog.setAttribute("data-closing", "");
      const animations = dialog.getAnimations({ subtree: true });
      if (animations.length > 0) {
        await Promise.race([
          Promise.allSettled(animations.map((anim) => anim.finished)),
          new Promise((resolve) => window.setTimeout(resolve, 400))
        ]);
      }
      if (!dialog.hasAttribute("data-closing")) return;
      dialog.removeAttribute("data-closing");
    }
    dialog.close();
  }

  if (lightbox && lightboxTitle && lightboxImg && lightboxCaption) {
    document.addEventListener("click", (event) => {
      const trigger = event.target.closest(".shot__zoom");
      if (!trigger) return;
      const figure = trigger.closest("figure");
      if (!figure) return;

      const source = figure.querySelector("picture source[srcset]");
      const img = figure.querySelector("img");
      const label = figure.querySelector(".shot__label");
      const caption = figure.querySelector("figcaption.demo");
      if (!img) return;

      const hiResSrc = source ? source.getAttribute("srcset") : img.getAttribute("src");
      if (hiResSrc) lightboxImg.setAttribute("src", hiResSrc);
      lightboxImg.setAttribute("alt", img.getAttribute("alt") || "");
      lightboxTitle.textContent = label ? label.textContent.trim() : img.getAttribute("alt") || "";
      lightboxCaption.textContent = caption ? caption.textContent.trim() : "";
      lightbox.removeAttribute("data-closing");
      lightbox.showModal();
    });

    lightbox.addEventListener("close", () => {
      lightbox.removeAttribute("data-closing");
      lightbox.returnValue = "";
    });

    lightbox.addEventListener("cancel", (event) => {
      if (!supportsTopLayerExit() && event.cancelable) {
        event.preventDefault();
        closeTopLayer(lightbox);
      }
    });

    const closeBtn = lightbox.querySelector(".lightbox__close");
    if (closeBtn) {
      closeBtn.addEventListener("click", (event) => {
        if (!supportsTopLayerExit()) {
          event.preventDefault();
          closeTopLayer(lightbox);
        }
      });
    }

    // Light-dismiss fallback for browsers without native <dialog closedby="any">
    if (!("closedBy" in HTMLDialogElement.prototype)) {
      const isOutside = (event) => {
        const rect = lightbox.getBoundingClientRect();
        return (
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom
        );
      };
      let pressedOutside = false;
      lightbox.addEventListener("pointerdown", (event) => {
        pressedOutside = isOutside(event);
      });
      lightbox.addEventListener("pointerup", (event) => {
        if (pressedOutside && isOutside(event)) {
          closeTopLayer(lightbox);
        }
        pressedOutside = false;
      });
    }
  }
})();
