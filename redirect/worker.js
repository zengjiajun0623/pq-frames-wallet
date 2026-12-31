/**
 * The other names lead to the one address, and never serve the wallet: a passkey belongs to the host it was made on.
 * Plain http to the address itself leads to the same page over https.
 */
export default {
  fetch(request) {
    const { hostname, pathname, search } = new URL(request.url);
    const location = 'https://pqacc.org' + (hostname === 'pqacc.org' ? pathname + search : '/');
    return new Response(null, { status: 301, headers: { location, 'strict-transport-security': 'max-age=31536000' } });
  },
};
