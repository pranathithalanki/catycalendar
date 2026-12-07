export async function notifyDeadlineChange(client) {
  try {
    const {data: {session}, error} = await client.auth.getSession();
    if (error || !session) return;
    const response = await fetch('./api/calendar-email', {
      method: 'POST', headers: {Authorization: 'Bearer ' + session.access_token, 'Content-Type': 'application/json'},
      body: JSON.stringify({action: 'event'})
    });
    if (!response.ok) console.error('Deadline email evaluation failed', response.status);
  } catch (error) {
    console.error('Deadline email evaluation failed', error.name);
  }
}
