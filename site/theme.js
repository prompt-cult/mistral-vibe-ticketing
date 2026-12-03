(function () {
  "use strict";

  var storageKey = "mistral-vibe-ticketing-theme";
  var allowedThemes = ["auto", "light", "navy", "ayu"];
  var root = document.documentElement;
  var picker = document.getElementById("theme-picker");
  var toggle = document.getElementById("theme-toggle");
  var label = document.getElementById("theme-toggle-label");
  var menu = document.getElementById("theme-menu");
  var options = Array.prototype.slice.call(menu.querySelectorAll("[data-theme-choice]"));
  var themeColor = document.querySelector('meta[name="theme-color"]');

  if (!picker || !toggle || !label || !menu || options.length === 0) {
    return;
  }

  function readTheme() {
    try {
      var saved = localStorage.getItem(storageKey);
      if (allowedThemes.indexOf(saved) !== -1) {
        return saved;
      }
    } catch (error) {}
    return "auto";
  }

  function effectiveTheme(theme) {
    return theme === "auto" ? "ayu" : theme;
  }

  function themeLabel(theme) {
    if (theme === "light") return "Light";
    if (theme === "navy") return "Navy";
    return "Ayu";
  }

  function updateThemeColor() {
    if (!themeColor) return;
    themeColor.content = window.getComputedStyle(root).backgroundColor;
  }

  function updateSelection(theme) {
    options.forEach(function (option) {
      option.setAttribute("aria-checked", option.dataset.themeChoice === theme ? "true" : "false");
    });
    label.textContent = themeLabel(theme);
  }

  function setTheme(theme, store) {
    if (allowedThemes.indexOf(theme) === -1) {
      theme = "auto";
    }
    root.dataset.theme = theme;
    if (store) {
      try {
        localStorage.setItem(storageKey, theme);
      } catch (error) {}
    }
    updateSelection(theme);
    window.requestAnimationFrame(updateThemeColor);
  }

  function selectedOption() {
    return options.find(function (option) {
      return option.getAttribute("aria-checked") === "true";
    }) || options[0];
  }

  function openMenu() {
    menu.dataset.open = "true";
    toggle.setAttribute("aria-expanded", "true");
    selectedOption().focus();
  }

  function closeMenu(returnFocus) {
    menu.dataset.open = "false";
    toggle.setAttribute("aria-expanded", "false");
    if (returnFocus) {
      toggle.focus();
    }
  }

  function isOpen() {
    return menu.dataset.open === "true";
  }

  toggle.addEventListener("click", function () {
    if (isOpen()) {
      closeMenu(false);
    } else {
      openMenu();
    }
  });

  menu.addEventListener("click", function (event) {
    var option = event.target.closest("[data-theme-choice]");
    if (!option || !menu.contains(option)) return;
    setTheme(option.dataset.themeChoice, true);
    closeMenu(true);
  });

  menu.addEventListener("keydown", function (event) {
    var index = options.indexOf(document.activeElement);
    var nextIndex = null;

    if (event.key === "Escape") {
      event.preventDefault();
      closeMenu(true);
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      nextIndex = index < 0 ? 0 : (index + 1) % options.length;
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      nextIndex = index < 0 ? options.length - 1 : (index - 1 + options.length) % options.length;
    } else if (event.key === "Home") {
      event.preventDefault();
      nextIndex = 0;
    } else if (event.key === "End") {
      event.preventDefault();
      nextIndex = options.length - 1;
    }

    if (nextIndex !== null) {
      options[nextIndex].focus();
    }
  });

  picker.addEventListener("focusout", function (event) {
    if (event.relatedTarget && !picker.contains(event.relatedTarget) && isOpen()) {
      closeMenu(false);
    }
  });

  document.addEventListener("click", function (event) {
    if (isOpen() && !picker.contains(event.target)) {
      closeMenu(false);
    }
  });

  setTheme(readTheme(), false);
})();
