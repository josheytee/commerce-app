/*
 * Ojalanta Developer Portal: theme. Loaded in <head>, before the page is
 * painted, so there is no flash of the wrong theme. The choice (light,
 * dark or system) is the only thing the portal keeps in localStorage.
 */
(function () {
  var KEY = 'ojalanta-developers-theme';
  var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  function stored() {
    try {
      var v = localStorage.getItem(KEY);
      return v === 'light' || v === 'dark' ? v : 'system';
    } catch (e) {
      return 'system';
    }
  }

  function resolve(choice) {
    if (choice === 'light' || choice === 'dark') return choice;
    return media && media.matches ? 'dark' : 'light';
  }

  var listeners = [];

  function apply(choice) {
    var theme = resolve(choice);
    var root = document.documentElement;
    root.setAttribute('data-theme', theme);
    root.setAttribute('data-theme-choice', choice);
    root.style.colorScheme = theme;
    listeners.forEach(function (fn) {
      fn(theme, choice);
    });
  }

  window.OjalantaTheme = {
    choice: stored,
    current: function () {
      return resolve(stored());
    },
    set: function (choice) {
      try {
        if (choice === 'system') localStorage.removeItem(KEY);
        else localStorage.setItem(KEY, choice);
      } catch (e) {
        /* private mode: the choice lasts for this page only */
      }
      apply(choice);
    },
    onChange: function (fn) {
      listeners.push(fn);
    },
  };

  if (media) {
    var follow = function () {
      if (stored() === 'system') apply('system');
    };
    if (media.addEventListener) media.addEventListener('change', follow);
    else if (media.addListener) media.addListener(follow);
  }
  // Another tab changed the theme
  window.addEventListener('storage', function (e) {
    if (e.key === KEY) apply(stored());
  });

  apply(stored());
})();
