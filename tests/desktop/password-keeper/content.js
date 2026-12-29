chrome.runtime.sendMessage("seen").then((answer) => {
  document.documentElement.dataset.keeper = JSON.stringify(answer?.here ?? answer);
});
