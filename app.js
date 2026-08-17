(function () {
  "use strict";

  let DATA = null; // { modules: { key: { title, questions: [...] } } }
  let quiz = [];    // working copy of selected questions, each with shuffled choices
  let currentIndex = 0;
  let userAnswers = []; // parallel array: array of selected choice-indexes per question

  const el = (id) => document.getElementById(id);

  const screens = {
    setup: el("screen-setup"),
    quiz: el("screen-quiz"),
    recap: el("screen-recap"),
  };

  function showScreen(name) {
    Object.values(screens).forEach((s) => s.classList.add("hidden"));
    screens[name].classList.remove("hidden");
    window.scrollTo({ top: 0, behavior: "instant" in window ? "instant" : "auto" });
  }

  function letterFor(idx) {
    return String.fromCharCode(65 + idx); // A, B, C, ...
  }

  function shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  // ---------- Setup screen ----------

  function renderModuleList() {
    const container = el("module-list");
    container.innerHTML = "";
    Object.entries(DATA.modules).forEach(([key, mod]) => {
      const row = document.createElement("label");
      row.className = "module-row checked";
      row.dataset.key = key;
      row.innerHTML = `
        <span class="module-row-label">
          <span class="module-row-title">${mod.title}</span>
          <span class="module-row-count">${mod.questions.length} questions</span>
        </span>
        <input type="checkbox" checked data-key="${key}">
      `;
      container.appendChild(row);
      const input = row.querySelector("input");
      input.addEventListener("change", () => {
        row.classList.toggle("checked", input.checked);
        updateAvailableCount();
      });
    });
  }

  function getSelectedKeys() {
    return Array.from(document.querySelectorAll("#module-list input:checked")).map(
      (i) => i.dataset.key
    );
  }

  function updateAvailableCount() {
    const keys = getSelectedKeys();
    const total = keys.reduce((sum, k) => sum + DATA.modules[k].questions.length, 0);
    el("available-count").textContent = `${total} question${total === 1 ? "" : "s"} selected`;
    el("start-btn").disabled = total === 0;
  }

  el("select-all").addEventListener("click", () => {
    document.querySelectorAll("#module-list input").forEach((i) => {
      i.checked = true;
      i.closest(".module-row").classList.add("checked");
    });
    updateAvailableCount();
  });

  el("select-none").addEventListener("click", () => {
    document.querySelectorAll("#module-list input").forEach((i) => {
      i.checked = false;
      i.closest(".module-row").classList.remove("checked");
    });
    updateAvailableCount();
  });

  el("start-btn").addEventListener("click", startQuiz);

  function startQuiz() {
    const keys = getSelectedKeys();
    const shuffleQ = el("opt-shuffle-questions").checked;
    const shuffleA = el("opt-shuffle-choices").checked;
    const limitVal = el("opt-limit").value;

    let pool = [];
    keys.forEach((key) => {
      const mod = DATA.modules[key];
      mod.questions.forEach((q) => {
        pool.push({ ...q, moduleKey: key, moduleTitle: mod.title });
      });
    });

    if (shuffleQ) shuffle(pool);
    if (limitVal !== "all") {
      const n = parseInt(limitVal, 10);
      pool = pool.slice(0, n);
    }

    quiz = pool.map((q) => {
      if (q.type === "matching") {
        let order = q.options.map((_, i) => i);
        if (shuffleA) shuffle(order);
        const options = order.map((i) => q.options[i]);
        // q.correct[i] is a list of acceptable original-option indices for
        // prompt i (some prompts accept several interchangeable options).
        const correct = q.correct.map((origIdxList) =>
          origIdxList.map((origIdx) => order.indexOf(origIdx))
        );
        return { ...q, options, correct };
      }
      let order = q.choices.map((_, i) => i);
      if (shuffleA) shuffle(order);
      const choices = order.map((i) => q.choices[i]);
      const correct = order.reduce((acc, origIdx, newIdx) => {
        if (q.correct.includes(origIdx)) acc.push(newIdx);
        return acc;
      }, []);
      return { ...q, choices, correct };
    });

    userAnswers = quiz.map(() => []);
    currentIndex = 0;
    showScreen("quiz");
    renderQuestion();
  }

  // ---------- Quiz screen ----------

  el("quit-btn").addEventListener("click", () => {
    if (confirm("Quit this quiz and return to setup? Your progress will be lost.")) {
      showScreen("setup");
    }
  });

  el("next-btn").addEventListener("click", () => {
    if (currentIndex < quiz.length - 1) {
      currentIndex++;
      renderQuestion();
    } else {
      finishQuiz();
    }
  });

  function renderQuestion() {
    const q = quiz[currentIndex];
    const isMatching = q.type === "matching";
    const isMulti = !isMatching && q.correct.length > 1;

    el("progress-fill").style.width = `${((currentIndex) / quiz.length) * 100}%`;
    el("progress-label").textContent = `${currentIndex + 1} / ${quiz.length}`;
    el("question-module-tag").textContent = q.moduleTitle;
    el("question-number").textContent = `${currentIndex + 1}.`;
    el("question-text").textContent = q.text;
    const marks = isMatching ? q.prompts.length : q.correct.length > 1 ? q.correct.length : 1;
    el("question-marks").textContent = `(${marks} mark${marks === 1 ? "" : "s"})`;

    const img = el("question-image");
    if (q.image) {
      img.src = q.image;
      img.classList.remove("hidden");
    } else {
      img.classList.add("hidden");
      img.removeAttribute("src");
    }

    const hint = el("multi-hint");
    hint.classList.toggle("hidden", !(isMulti || isMatching));
    hint.textContent = isMatching
      ? "Match each item on the left with the correct option."
      : "Select all that apply";

    el("next-btn").disabled = true;
    el("next-btn").textContent = currentIndex === quiz.length - 1 ? "Finish" : "Next";

    if (isMatching) {
      renderMatchingQuestion(q);
    } else {
      renderChoiceQuestion(q, isMulti);
    }
  }

  function renderChoiceQuestion(q, isMulti) {
    const list = el("choices-list");
    list.innerHTML = "";
    list.className = "choices";
    const selected = new Set(userAnswers[currentIndex]);
    let revealed = false;

    const inputs = [];

    function revealAnswer() {
      revealed = true;
      list.classList.add("locked");
      inputs.forEach((input) => (input.disabled = true));
      const labels = list.querySelectorAll(".choice");
      labels.forEach((label, idx) => {
        const isCorrect = q.correct.includes(idx);
        const wasSelected = selected.has(idx);
        label.classList.remove("selected");
        const icon = label.querySelector(".choice-icon");
        if (isCorrect) {
          label.classList.add("reveal-correct");
          icon.textContent = "✓";
        } else if (wasSelected) {
          label.classList.add("reveal-incorrect");
          icon.textContent = "✗";
        }
      });
      el("next-btn").disabled = false;
    }

    q.choices.forEach((choiceText, idx) => {
      const label = document.createElement("label");
      label.className = "choice" + (selected.has(idx) ? " selected" : "");
      const input = document.createElement("input");
      input.type = isMulti ? "checkbox" : "radio";
      input.name = "choice";
      input.className = "sr-only";
      input.checked = selected.has(idx);
      input.addEventListener("change", () => {
        if (revealed) return;
        if (isMulti) {
          if (input.checked) selected.add(idx);
          else selected.delete(idx);
        } else {
          selected.clear();
          selected.add(idx);
        }
        userAnswers[currentIndex] = Array.from(selected);
        renderChoiceStates(selected);
        const readyToReveal = isMulti
          ? selected.size === q.correct.length
          : selected.size === 1;
        if (readyToReveal) revealAnswer();
      });
      inputs.push(input);
      const icon = document.createElement("span");
      icon.className = "choice-icon";
      const letter = document.createElement("span");
      letter.className = "choice-letter";
      letter.textContent = letterFor(idx) + ".";
      const text = document.createElement("span");
      text.className = "choice-text";
      text.textContent = choiceText;
      label.appendChild(input);
      label.appendChild(icon);
      label.appendChild(letter);
      label.appendChild(text);
      list.appendChild(label);
    });
  }

  function renderChoiceStates(selected) {
    const labels = el("choices-list").querySelectorAll(".choice");
    labels.forEach((label, idx) => {
      label.classList.toggle("selected", selected.has(idx));
    });
  }

  function renderMatchingQuestion(q) {
    const list = el("choices-list");
    list.innerHTML = "";
    list.className = "matching-list";

    const given = new Array(q.prompts.length).fill(-1);
    let revealed = false;
    const selects = [];

    function revealAnswer() {
      revealed = true;
      list.classList.add("locked");
      selects.forEach((s) => (s.disabled = true));
      const rows = list.querySelectorAll(".match-row");
      rows.forEach((row, i) => {
        const isCorrect = q.correct[i].includes(given[i]);
        row.classList.add(isCorrect ? "match-correct" : "match-incorrect");
        row.querySelector(".match-icon").textContent = isCorrect ? "✓" : "✗";
        if (!isCorrect) {
          const note = row.querySelector(".match-correct-note");
          const acceptable = q.correct[i].map((idx) => q.options[idx]).join(" — or — ");
          note.textContent = `Correct: ${acceptable}`;
          note.classList.remove("hidden");
        }
      });
      userAnswers[currentIndex] = given.slice();
      el("next-btn").disabled = false;
    }

    q.prompts.forEach((promptText, i) => {
      const row = document.createElement("div");
      row.className = "match-row";

      const promptLine = document.createElement("div");
      promptLine.className = "match-prompt-line";
      const promptSpan = document.createElement("span");
      promptSpan.className = "match-prompt";
      promptSpan.textContent = promptText;
      const icon = document.createElement("span");
      icon.className = "match-icon";
      promptLine.appendChild(promptSpan);
      promptLine.appendChild(icon);

      const select = document.createElement("select");
      select.className = "match-select";
      const placeholder = document.createElement("option");
      placeholder.value = "";
      placeholder.textContent = "— select an answer —";
      select.appendChild(placeholder);
      q.options.forEach((optText, optIdx) => {
        const opt = document.createElement("option");
        opt.value = String(optIdx);
        opt.textContent = optText;
        select.appendChild(opt);
      });
      select.addEventListener("change", () => {
        if (revealed) return;
        given[i] = select.value === "" ? -1 : parseInt(select.value, 10);
        if (given.every((v) => v !== -1)) revealAnswer();
      });
      selects.push(select);

      const note = document.createElement("div");
      note.className = "match-correct-note hidden";

      row.appendChild(promptLine);
      row.appendChild(select);
      row.appendChild(note);
      list.appendChild(row);
    });
  }

  // ---------- Recap screen ----------

  function arraysEqualAsSets(a, b) {
    if (a.length !== b.length) return false;
    const sa = new Set(a);
    return b.every((x) => sa.has(x));
  }

  function isAnswerCorrect(q, given) {
    if (q.type === "matching") {
      if (!Array.isArray(given) || given.length !== q.correct.length) return false;
      return given.every((v, i) => q.correct[i].includes(v));
    }
    return arraysEqualAsSets(given, q.correct);
  }

  el("restart-btn").addEventListener("click", () => {
    showScreen("setup");
  });

  function finishQuiz() {
    const results = quiz.map((q, i) => {
      const given = userAnswers[i] || [];
      const isCorrect = isAnswerCorrect(q, given);
      return { q, given, isCorrect };
    });

    const score = results.filter((r) => r.isCorrect).length;
    const pct = quiz.length ? Math.round((score / quiz.length) * 100) : 0;
    el("score-line").textContent = `${score} / ${quiz.length} correct (${pct}%)`;

    const wrong = results.filter((r) => !r.isCorrect);
    const correct = results.filter((r) => r.isCorrect);

    const wrongSection = el("recap-wrong-section");
    const wrongList = el("recap-wrong-list");
    wrongList.innerHTML = "";
    if (wrong.length === 0) {
      wrongSection.classList.add("hidden");
    } else {
      wrongSection.classList.remove("hidden");
      wrong.forEach((r) => wrongList.appendChild(renderWrongItem(r)));
    }

    const correctList = el("recap-correct-list");
    correctList.innerHTML = "";
    correct.forEach((r) => correctList.appendChild(renderCorrectItem(r)));

    showScreen("recap");
  }

  function renderWrongItem(r) {
    const { q, given } = r;
    const wrap = document.createElement("div");
    wrap.className = "recap-item";

    const header = document.createElement("div");
    header.className = "recap-item-header";
    header.innerHTML = `<p class="recap-q-text"></p><span class="recap-badge wrong">Missed</span>`;
    header.querySelector(".recap-q-text").textContent = q.text;
    wrap.appendChild(header);

    if (q.image) {
      const img = document.createElement("img");
      img.className = "recap-image";
      img.src = q.image;
      wrap.appendChild(img);
    }

    wrap.appendChild(q.type === "matching" ? renderMatchingRecapList(q, given) : renderChoiceRecapList(q, given));

    if (q.explanation) {
      const exp = document.createElement("div");
      exp.className = "recap-explanation";
      exp.textContent = q.explanation;
      wrap.appendChild(exp);
    }

    return wrap;
  }

  function renderChoiceRecapList(q, given) {
    const list = document.createElement("ul");
    list.className = "recap-choice-list";
    q.choices.forEach((text, idx) => {
      const isCorrect = q.correct.includes(idx);
      const wasGiven = given.includes(idx);
      const li = document.createElement("li");
      let cls = "recap-choice";
      let icon = "";
      if (isCorrect) {
        cls += " correct-answer";
        icon = "✓";
      } else if (wasGiven) {
        cls += " your-wrong";
        icon = "✗";
      }
      li.className = cls;
      li.innerHTML = `<span class="recap-choice-letter"></span><span></span>`;
      li.querySelector(".recap-choice-letter").textContent = `${icon} ${letterFor(idx)}.`.trim();
      li.querySelector("span:last-child").textContent = text;
      list.appendChild(li);
    });
    return list;
  }

  function renderMatchingRecapList(q, given) {
    const list = document.createElement("ul");
    list.className = "recap-choice-list";
    q.prompts.forEach((promptText, i) => {
      const givenIdx = Array.isArray(given) ? given[i] : -1;
      const isCorrect = q.correct[i].includes(givenIdx);
      const li = document.createElement("li");
      li.className = "recap-choice" + (isCorrect ? " correct-answer" : " your-wrong");

      const iconSpan = document.createElement("span");
      iconSpan.className = "recap-choice-letter";
      iconSpan.textContent = isCorrect ? "✓" : "✗";

      const bodyWrap = document.createElement("span");
      bodyWrap.className = "recap-match-body";
      const bodyText = document.createElement("span");
      const givenText = givenIdx >= 0 ? q.options[givenIdx] : "(no answer)";
      bodyText.textContent = `${promptText}: ${givenText}`;
      bodyWrap.appendChild(bodyText);

      if (!isCorrect) {
        const note = document.createElement("span");
        note.className = "recap-correct-inline";
        const acceptable = q.correct[i].map((idx) => q.options[idx]).join(" — or — ");
        note.textContent = `Correct: ${acceptable}`;
        bodyWrap.appendChild(note);
      }

      li.appendChild(iconSpan);
      li.appendChild(bodyWrap);
      list.appendChild(li);
    });
    return list;
  }

  function renderCorrectItem(r) {
    const { q } = r;
    const wrap = document.createElement("div");
    wrap.className = "recap-item recap-correct-compact";
    const p = document.createElement("p");
    p.className = "recap-q-text";
    p.textContent = q.text;
    const badge = document.createElement("span");
    badge.className = "recap-badge correct";
    badge.textContent = "Correct";
    wrap.appendChild(p);
    wrap.appendChild(badge);
    return wrap;
  }

  // ---------- Boot ----------

  fetch("data/questions.json")
    .then((r) => r.json())
    .then((data) => {
      DATA = data;
      renderModuleList();
      updateAvailableCount();
    })
    .catch((err) => {
      el("module-list").textContent = "Failed to load questions.json — did you run the scraper?";
      console.error(err);
    });
})();
