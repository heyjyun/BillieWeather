function span(className) {
  const element = document.createElement("span");
  element.className = className;
  return element;
}
export function prepare(original) {
  if (original.querySelector(".bw-action-faces")) return original;
  let button = original;
  if (original instanceof HTMLInputElement) {
    button = document.createElement("button");
    for (const attr of original.attributes) button.setAttribute(attr.name, attr.value);
    button.textContent = original.value;
    original.replaceWith(button);
  }
  const faces = span("bw-action-faces");
  const idle = span("bw-action-idle");
  idle.append(...button.childNodes);
  const wait = span("bw-action-wait");
  const dots = span("bw-dots");
  dots.setAttribute("aria-hidden", "true");
  dots.append(...Array.from({length: 3}, () => document.createElement("i")));
  wait.append(dots, button.dataset.feedbackLabel);
  faces.append(idle, wait);
  button.append(faces);
  return button;
}

export function setPending(button, pending) {
  if (pending) {
    if (button.hasAttribute("aria-label")) {
      button.dataset.idleAriaLabel = button.getAttribute("aria-label");
      button.setAttribute("aria-label", button.dataset.feedbackLabel);
    }
    button.dataset.pending = "true";
    button.setAttribute("aria-disabled", "true");
    button.setAttribute("aria-busy", "true");
  } else {
    if (button.dataset.idleAriaLabel !== undefined) {
      button.setAttribute("aria-label", button.dataset.idleAriaLabel);
      delete button.dataset.idleAriaLabel;
    }
    delete button.dataset.pending;
    button.removeAttribute("aria-disabled");
    button.removeAttribute("aria-busy");
  }
}

export function idleLabel(button, value) {
  button.value = value;
  button.querySelector(".bw-action-idle").textContent = value;
}
