// Keeps the server code in this folder from being downloaded as ordinary files.
export const onRequest = () => new Response("Not found", { status: 404 });
