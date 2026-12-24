// Nature's Prime Run — registro do service worker + botão "Instalar aplicativo"
(function () {
  'use strict';
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').catch(function () { /* sem PWA, site normal */ });
    });
  }

  var btn = document.getElementById('btnInstalarApp');
  if (!btn) return;

  var jaInstalado = window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true;
  if (jaInstalado) return; // já está no aplicativo instalado

  var promptEvento = null;
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    promptEvento = e;
    btn.hidden = false;
  });
  window.addEventListener('appinstalled', function () {
    promptEvento = null;
    btn.hidden = true;
  });

  var ehIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
  if (ehIOS) btn.hidden = false; // iPhone não dispara beforeinstallprompt

  btn.addEventListener('click', function () {
    if (promptEvento) {
      promptEvento.prompt();
      promptEvento.userChoice.then(function () { promptEvento = null; btn.hidden = true; });
    } else if (ehIOS) {
      alert('Para instalar no iPhone:\n1) Toque em Compartilhar (quadrado com seta)\n2) Toque em "Adicionar à Tela de Início"\n3) Confirme em "Adicionar"');
    } else {
      alert('Para instalar: abra o menu do navegador (⋮) e toque em "Instalar aplicativo" ou "Adicionar à tela inicial".');
    }
  });
})();
