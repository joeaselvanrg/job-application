/**
 * Reads the visible application form inside the page: fields with their
 * labels (never their position), radio/checkbox groups keyed by name,
 * prefilled values, validation errors, headings, and buttons. Elements are
 * tagged with data-runner-id / data-runner-button so actions target exactly
 * the field or button that was read.
 */

const FINAL_BUTTON = /^(submit|submit application|submit your application|submit my application|send application|send|review and submit|finish|finish application|complete application|apply|apply now)$/i;
const ADVANCE_BUTTON = /^(next|next step|continue|continue to next step|continue to review|review|review your application|review application|save and continue|save & continue|proceed)$/i;
const CONFIRMATION_TEXT = /(your application was sent|application (has been |was )?(submitted|sent|received)|thank you for (applying|your application)|thanks for applying|successfully applied|applied successfully|you have (successfully )?applied|we('ve| have) received your application)/i;

function browserCapture(args) {
  const rootSelectors = (args && args.rootSelectors) || [];
  const textOf = (element) => String(element?.innerText || element?.textContent || "").replace(/\s+/g, " ").trim();
  const visible = (element) => {
    if (!element) return false;
    const style = getComputedStyle(element);
    if (style.visibility === "hidden" || style.display === "none") return false;
    return !!(element.offsetWidth || element.offsetHeight || element.getClientRects().length);
  };
  const editableIn = (node) => [...node.querySelectorAll("input, textarea, select, [role='radio'], [role='checkbox'], [role='combobox']")]
    .filter((element) => !/^(hidden|submit|button|image|reset|search)$/i.test(element.getAttribute("type") || ""))
    .filter((element) => visible(element) || (element.getAttribute("type") || "").toLowerCase() === "file");
  const isSearchForm = (form) => {
    if (form.closest("header, nav, [role='search']") || form.getAttribute("role") === "search") return true;
    if (/search/i.test(form.getAttribute("action") || "")) return true;
    const fields = editableIn(form);
    return fields.length <= 2 && fields.some((element) => /^(q|query|keywords?|search|location|l)$/i.test(element.getAttribute("name") || "") || /search/i.test(element.getAttribute("placeholder") || element.getAttribute("aria-label") || ""));
  };

  const findRoot = () => {
    for (const selector of rootSelectors) {
      try {
        const node = [...document.querySelectorAll(selector)].find(visible);
        if (node) return { node, kind: `selector:${selector}` };
      } catch (error) {
        // A selector that is invalid on this page is ignored.
      }
    }
    const dialog = [...document.querySelectorAll("[role='dialog'], [aria-modal='true'], dialog[open]")]
      .filter(visible)
      .find((node) => /apply|application|resume|contact info|phone|email/i.test(textOf(node)) && node.querySelector("input, select, textarea, button"));
    if (dialog) return { node: dialog, kind: "dialog" };
    const dismiss = [...document.querySelectorAll("button")].find((element) => /^(dismiss|close)$/i.test((element.getAttribute("aria-label") || textOf(element)).trim()));
    let node = dismiss ? dismiss.parentElement : null;
    for (let depth = 0; depth < 8 && node; depth += 1) {
      const text = node.innerText || "";
      if (/apply to /i.test(text) && /contact info|email address|phone|resume|\d\s*\/\s*\d+\s*pages|\d+%/i.test(text)) return { node, kind: "apply-panel" };
      node = node.parentElement;
    }
    const forms = [...document.querySelectorAll("form")].filter(visible).filter((form) => !isSearchForm(form));
    const best = forms.map((form) => ({ form, count: editableIn(form).length })).sort((a, b) => b.count - a.count)[0];
    if (best && best.count) return { node: best.form, kind: "form" };
    return { node: document.body || document.documentElement, kind: "page" };
  };

  const { node: root, kind: rootKind } = findRoot();
  document.querySelectorAll("[data-runner-id], [data-runner-button]").forEach((element) => {
    element.removeAttribute("data-runner-id");
    element.removeAttribute("data-runner-button");
  });
  let nextId = 0;
  const mark = (element) => {
    const id = String(nextId);
    nextId += 1;
    element.setAttribute("data-runner-id", id);
    return id;
  };
  const labelFor = (element) => {
    if (element.id) {
      const linked = document.querySelector(`label[for="${CSS.escape(element.id)}"]`);
      if (linked && textOf(linked)) return textOf(linked).slice(0, 200);
    }
    const labelledBy = element.getAttribute("aria-labelledby");
    if (labelledBy) {
      const text = labelledBy.split(/\s+/).map((id) => textOf(document.getElementById(id))).filter(Boolean).join(" ");
      if (text) return text.slice(0, 200);
    }
    const aria = element.getAttribute("aria-label");
    if (aria) return aria.trim().slice(0, 200);
    const wrapping = element.closest("label");
    if (wrapping) {
      const text = textOf(wrapping).replace(textOf(element), "").trim();
      if (text) return text.slice(0, 200);
    }
    let node = element.parentElement;
    for (let depth = 0; depth < 4 && node && root.contains(node); depth += 1) {
      const label = [...node.children].find((child) => /^(LABEL|LEGEND|SPAN|H2|H3|H4|P|DIV)$/.test(child.tagName) && !child.contains(element) && !child.querySelector("input, textarea, select") && textOf(child).length > 1 && textOf(child).length < 200);
      if (label) return textOf(label);
      node = node.parentElement;
    }
    return element.getAttribute("placeholder") || element.getAttribute("name") || "";
  };
  const groupQuestion = (elements) => {
    const first = elements[0];
    const group = first.closest("[role='radiogroup'], [role='group'], fieldset");
    if (group && elements.every((element) => group.contains(element))) {
      const labelledBy = group.getAttribute("aria-labelledby");
      const labelled = labelledBy ? labelledBy.split(/\s+/).map((id) => textOf(document.getElementById(id))).filter(Boolean).join(" ") : "";
      const legend = textOf(group.querySelector("legend")) || group.getAttribute("aria-label") || "";
      if (labelled || legend) return (labelled || legend).replace(/\s*Required\s*$/i, "").slice(0, 200);
    }
    let common = first.parentElement;
    while (common && !elements.every((element) => common.contains(element))) common = common.parentElement;
    let branch = common;
    let node = common ? common.parentElement : null;
    for (let depth = 0; depth < 6 && node; depth += 1) {
      const children = [...node.children];
      const before = children.slice(0, children.indexOf(branch)).reverse();
      const heading = before.find((child) => !child.querySelector("input, textarea, select") && textOf(child).length > 2 && textOf(child).length < 200);
      if (heading) return textOf(heading);
      if (node === root) break;
      branch = node;
      node = node.parentElement;
    }
    return "";
  };

  const fields = [];
  const groups = new Map();
  for (const element of editableIn(root)) {
    if (element.closest("header, nav, [role='search']")) continue;
    const role = element.getAttribute("role");
    let type = element.tagName === "TEXTAREA" ? "textarea" : element.tagName === "SELECT" ? "select" : (element.getAttribute("type") || "text").toLowerCase();
    if (role === "radio" && element.tagName !== "INPUT") type = "radio";
    if (role === "checkbox" && element.tagName !== "INPUT") type = "checkbox";
    if (role === "combobox" && element.tagName !== "INPUT") continue;
    const required = element.required || element.getAttribute("aria-required") === "true" || !!element.closest("[aria-required='true']");
    if (type === "radio" || type === "checkbox") {
      const name = element.getAttribute("name");
      const container = element.closest("[role='radiogroup'], [role='group'], fieldset");
      const key = name ? `${type}:name:${name}` : container ? `${type}:group:${container.id || [...document.querySelectorAll("[role='radiogroup'], [role='group'], fieldset")].indexOf(container)}` : `${type}:single:${fields.length}`;
      const groupKey = type === "checkbox" && !name && !container ? `${key}:${fields.length}` : key;
      if (!groups.has(groupKey)) {
        const field = { label: "", type, required, options: [], optionIds: {}, elements: [], selected: [] };
        groups.set(groupKey, field);
        fields.push(field);
      }
      const field = groups.get(groupKey);
      const option = labelFor(element) || element.value || textOf(element);
      field.options.push(option);
      field.optionIds[option] = mark(element);
      field.elements.push(element);
      if (element.checked || element.getAttribute("aria-checked") === "true") field.selected.push(option);
      if (required) field.required = true;
      continue;
    }
    let value = "";
    if (type === "select") {
      const chosen = element.options[element.selectedIndex];
      const label = chosen ? (chosen.label || chosen.textContent || "").trim() : "";
      if (element.selectedIndex > 0 && label && !/^(select|choose|please select|--)/i.test(label)) value = label;
    } else if (type === "file") {
      value = element.files && element.files.length ? [...element.files].map((file) => file.name).join(", ") : "";
    } else {
      value = String(element.value || "").trim();
    }
    fields.push({
      label: labelFor(element),
      type,
      required,
      selector: mark(element),
      name: element.getAttribute("name") || "",
      autocomplete: element.getAttribute("autocomplete") || "",
      value,
      options: element.tagName === "SELECT" ? [...element.options].map((option) => (option.label || option.textContent || "").trim()).filter(Boolean) : [],
    });
  }
  for (const field of fields) {
    if (!field.elements) continue;
    if (field.type === "checkbox" && field.elements.length === 1) {
      const question = groupQuestion(field.elements);
      const own = field.options[0];
      field.label = question && own && !question.includes(own) ? `${question} ${own}` : question || own;
      field.selector = field.optionIds[own];
      field.checked = field.selected.length > 0;
      field.value = field.checked ? own : "";
    } else {
      field.label = groupQuestion(field.elements) || field.options.join(" / ");
      field.value = field.selected.join(", ");
    }
    delete field.elements;
  }

  let nextButton = 0;
  const buttonRefs = [...root.querySelectorAll("button, [role='button'], input[type='submit'], input[type='button'], a")]
    .filter(visible)
    .map((element) => {
      const text = textOf(element) || element.value || "";
      const aria = (element.getAttribute("aria-label") || "").trim();
      if (!text && !aria) return null;
      const ref = String(nextButton);
      nextButton += 1;
      element.setAttribute("data-runner-button", ref);
      return { ref, text: text.slice(0, 120), aria: aria.slice(0, 160), href: element.href || "", disabled: element.disabled === true || element.getAttribute("aria-disabled") === "true" };
    })
    .filter(Boolean)
    .slice(0, 150);
  const errors = [...root.querySelectorAll("[role='alert'], .artdeco-inline-feedback--error, .error, .field-error, [class*='error-message'], [data-testid*='error']")]
    .filter(visible).map(textOf).filter((text) => text && text.length < 300).slice(0, 10);
  const links = [...document.querySelectorAll("a")].map((element) => ({ text: textOf(element), aria: element.getAttribute("aria-label") || "", href: element.href })).filter((link) => link.href).slice(0, 80);
  const listings = [...document.querySelectorAll("h2, h3")].filter(visible).map(textOf).filter(Boolean).slice(0, 30);
  const headings = [...root.querySelectorAll("h1, h2, h3")].filter(visible).map(textOf).filter(Boolean).slice(0, 15);
  return {
    url: location.href,
    title: document.title,
    rootKind,
    text: textOf(root).slice(0, 20000),
    pageText: textOf(document.body).slice(0, 20000),
    buttons: buttonRefs.map((button) => button.aria || button.text),
    buttonRefs,
    links,
    listings,
    headings,
    errors,
    fields,
  };
}

async function capture(page, options = {}) {
  const args = { rootSelectors: options.rootSelectors || [] };
  try {
    return await page.evaluate(browserCapture, args);
  } catch (error) {
    if (!/context was destroyed|navigat/i.test(error.message)) throw error;
    await page.waitForLoadState("domcontentloaded", { timeout: 15000 }).catch(() => {});
    return page.evaluate(browserCapture, args);
  }
}

function buttonLabel(value) {
  return String(value || "").replace(/[›»→…]+/g, " ").replace(/\s+/g, " ").trim().replace(/[.:!]+$/, "").toLowerCase();
}

function buttonMatches(button, pattern) {
  return pattern.test(buttonLabel(button.text)) || pattern.test(buttonLabel(button.aria));
}

function findButton(snapshot, pattern) {
  const buttons = (snapshot.buttonRefs || []).filter((button) => !button.disabled);
  return buttons.find((button) => pattern.test(buttonLabel(button.text))) || buttons.find((button) => pattern.test(buttonLabel(button.aria))) || null;
}

function formButtons(snapshot) {
  return { advance: findButton(snapshot, ADVANCE_BUTTON), final: findButton(snapshot, FINAL_BUTTON) };
}

function isReviewStage(snapshot) {
  const blob = `${(snapshot.headings || []).join(" ")} ${snapshot.text || ""}`.toLowerCase();
  return /review your application|review and submit|review application/.test(blob);
}

function formSignature(snapshot) {
  return JSON.stringify([
    String(snapshot.url || "").split("#")[0],
    (snapshot.headings || [])[0] || "",
    (snapshot.fields || []).map((field) => [field.label, field.type]),
  ]);
}

async function clickButton(page, button) {
  const target = page.locator(`[data-runner-button="${button.ref}"]`).first();
  if (await target.count()) {
    await target.click();
    return;
  }
  const name = button.aria || button.text;
  await page.getByRole("button", { name, exact: true }).first().click();
}

function confirmationIn(text) {
  const match = String(text || "").match(CONFIRMATION_TEXT);
  return match ? match[0].trim() : null;
}

module.exports = {
  FINAL_BUTTON,
  ADVANCE_BUTTON,
  CONFIRMATION_TEXT,
  browserCapture,
  capture,
  buttonMatches,
  findButton,
  formButtons,
  isReviewStage,
  formSignature,
  clickButton,
  confirmationIn,
};
