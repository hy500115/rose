#include "Hash.h"
#include "octetStream.h"
#ifdef _WIN32
#include <malloc.h>
#endif

void hash_update(Hash *ctx, const void *data, unsigned long len)
{
    ctx->update(data, len);
}

Hash::Hash()
{
    // deal with alignment issues
    int error = 0;
#ifdef _WIN32
    state = (crypto_generichash_state*)_aligned_malloc(
            sizeof(crypto_generichash_state), 64);
    error = state ? 0 : 1;
#else
    error = posix_memalign((void**) &state, 64,
            sizeof(crypto_generichash_state));
#endif

    if (error)
        throw runtime_error(
                string("failed to allocate hash state: ") + strerror(error));

    reset();
}

Hash::~Hash()
{
#ifdef _WIN32
    _aligned_free(state);
#else
    free(state);
#endif
}

void Hash::reset()
{
    crypto_generichash_init(state, 0, 0, crypto_generichash_BYTES);
    size = 0;
}

void Hash::update(const octetStream& os)
{
    update(os.get_data(), os.get_length());
}

void Hash::update(const string& str)
{
    update(str.data(), str.size());
}

void Hash::final(octetStream& os)
{
    os.resize_precise(hash_length);
    os.reset_write_head();
    final(os.append(hash_length));
    reset();
}

octetStream Hash::final()
{
    octetStream res;
    final(res);
    return res;
}
