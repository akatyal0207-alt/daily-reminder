// The words on a lock-screen reminder. Android shows the action buttons.
// iPhone opens the app instead, and the same words are on that screen.

export function reminderActions(language) {
  if (language === "hi") {
    return [
      { action: "done", title: "Ho gaya" },
      { action: "later", title: "Abhi nahi" },
    ];
  }
  if (language === "hinglish") {
    return [
      { action: "done", title: "Ho gaya" },
      { action: "later", title: "Abhi nahi" },
    ];
  }
  return [
    { action: "done", title: "Done" },
    { action: "later", title: "Not yet" },
  ];
}

export function reminderQuestion(language) {
  if (language === "hi") return "Kya yeh ho gaya?";
  if (language === "hinglish") return "Kya yeh ho gaya?";
  return "Did this get done?";
}

export function buildReminderPayload({ task, reminder, deviceId, snoozeMinutes, language }) {
  const actions = reminderActions(language);
  return {
    title: "Daily Reminder",
    body: `${reminderQuestion(language)} ${task.title}`,
    tag: `task-${task.id}`,
    renotify: true,
    actions,
    data: {
      taskId: task.id,
      reminderId: reminder?.id || null,
      deviceId,
      snoozeMinutes: snoozeMinutes || 60,
      url: `/?answer=1&task=${encodeURIComponent(task.id)}`,
    },
  };
}
