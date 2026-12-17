"use strict";

const button = document.querySelector("#hello-button");
const message = document.querySelector("#message");
let clicks = 0;

button.addEventListener("click", () => {
  clicks += 1;
  message.textContent = `Hello from JavaScript — clicked ${clicks} time${clicks === 1 ? "" : "s"}.`;
});
