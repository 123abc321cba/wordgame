(() => {
  const stage = document.querySelector('.login-stage');
  const mascot = document.querySelector('.mascot');
  const eyes = document.querySelectorAll('.mascot-eye span');
  const usernameInputs = [document.getElementById('loginUsername'), document.getElementById('registerUsername')].filter(Boolean);
  const passwordInputs = [document.getElementById('loginPassword'), document.getElementById('registerPassword')].filter(Boolean);
  const goalButtons = document.querySelectorAll('.goal-btn');
  const customGoalInput = document.getElementById('customGoalInput');

  if (!stage || !mascot || !eyes.length) return;

  let mouseX = window.innerWidth / 2;
  let mouseY = window.innerHeight / 2;
  let state = 'idle';

  function setState(nextState) {
    state = nextState;
    stage.dataset.mascotState = nextState;
    if (nextState === 'password') {
      mascot.style.setProperty('--eye-x', '0px');
      mascot.style.setProperty('--eye-y', '0px');
    } else {
      updateEyes();
    }
  }

  function setGoalMood(key, customWords = 10) {
    const moodByKey = {
      light: 'calm',
      normal: 'happy',
      serious: 'excited',
      hard: 'proud',
      insane: 'party',
    };

    let mood = moodByKey[key] || 'happy';
    if (key === 'custom') {
      if (customWords >= 50) mood = 'party';
      else if (customWords >= 30) mood = 'proud';
      else if (customWords >= 20) mood = 'excited';
      else if (customWords <= 5) mood = 'calm';
    }
    stage.dataset.goalMood = mood;
  }

  function updateEyes() {
    if (state === 'password') return;
    const rect = mascot.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    const deltaX = mouseX - centerX;
    const deltaY = mouseY - centerY;
    const distance = Math.max(1, Math.hypot(deltaX, deltaY));
    const maxMove = state === 'username' ? 6 : 10;
    const eyeX = (deltaX / distance) * maxMove;
    const eyeY = (deltaY / distance) * maxMove;

    mascot.style.setProperty('--eye-x', `${eyeX.toFixed(2)}px`);
    mascot.style.setProperty('--eye-y', `${eyeY.toFixed(2)}px`);
  }

  document.addEventListener('mousemove', (event) => {
    mouseX = event.clientX;
    mouseY = event.clientY;
    updateEyes();
  }, { passive: true });

  usernameInputs.forEach((input) => {
    input.addEventListener('focus', () => setState('username'));
    input.addEventListener('input', () => setState('username'));
    input.addEventListener('blur', () => {
      if (!passwordInputs.includes(document.activeElement)) setState('idle');
    });
  });

  passwordInputs.forEach((input) => {
    input.addEventListener('focus', () => setState('password'));
    input.addEventListener('input', () => setState('password'));
    input.addEventListener('blur', () => setState('idle'));
  });

  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => setState('idle'));
  });

  goalButtons.forEach((button) => {
    button.addEventListener('click', () => {
      setGoalMood(button.dataset.key, Number(customGoalInput?.value) || 10);
      setState('username');
      window.setTimeout(() => {
        if (!usernameInputs.includes(document.activeElement) && !passwordInputs.includes(document.activeElement)) setState('idle');
      }, 680);
    });
  });

  customGoalInput?.addEventListener('input', () => setGoalMood('custom', Number(customGoalInput.value) || 10));

  setGoalMood('normal');
  updateEyes();
})();
