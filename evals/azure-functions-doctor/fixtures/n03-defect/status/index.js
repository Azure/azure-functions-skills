export async function status(context) {
    context.res = { status: 200, body: { status: 'ready' } };
}
