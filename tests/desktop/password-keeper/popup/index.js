const show = (answer) => {
  document.getElementById("out").textContent = JSON.stringify(answer);
};
chrome.runtime.sendMessage("seen").then(show, (error) => show({ error: error.message }));
document.addEventListener("click", () => {
  chrome.runtime.sendMessage("seen").then(show, (error) => show({ error: error.message }));
});
