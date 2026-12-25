// llama.cpp, as far as core/Engine.kt needs it. What it says and when is decided there; here one thing is done at a time.
#include <jni.h>

#include <cmath>
#include <string>
#include <vector>

#include "ggml-backend.h"
#include "llama.h"

namespace {
struct Held {
    llama_model * model = nullptr;
    llama_context * context = nullptr;
    llama_batch_ext * batch = nullptr;
    const llama_vocab * vocab = nullptr;
};
std::string why;

Held * held(jlong h) { return reinterpret_cast<Held *>(h); }

void drop(Held * h) {
    if (h->batch) llama_batch_ext_free(h->batch);
    if (h->context) llama_free(h->context);
    if (h->model) llama_model_free(h->model);
    delete h;
}

std::string text(JNIEnv * e, jstring s) {
    const char * c = e->GetStringUTFChars(s, nullptr);
    std::string out = c ? c : "";
    if (c) e->ReleaseStringUTFChars(s, c);
    return out;
}

jintArray ints(JNIEnv * e, const std::vector<jint> & v) {
    jintArray a = e->NewIntArray(static_cast<jsize>(v.size()));
    if (a) e->SetIntArrayRegion(a, 0, static_cast<jsize>(v.size()), v.data());
    return a;
}

jbyteArray bytes(JNIEnv * e, const void * d, size_t n) {
    jbyteArray a = e->NewByteArray(static_cast<jsize>(n));
    if (a) e->SetByteArrayRegion(a, 0, static_cast<jsize>(n), static_cast<const jbyte *>(d));
    return a;
}
}  // namespace

#define NATIVE(type, name) extern "C" JNIEXPORT type JNICALL Java_io_github_aes_1gcm_coding_core_Native_##name

// The libraries for the processors lie beside this one.
NATIVE(void, begin)(JNIEnv * e, jobject, jstring folder) {
    llama_log_set([](ggml_log_level, const char *, void *) {}, nullptr);
    ggml_backend_load_all_from_path(text(e, folder).c_str());
    llama_backend_init();
}

NATIVE(jstring, why)(JNIEnv * e, jobject) { return e->NewStringUTF(why.c_str()); }

NATIVE(jlong, open)(JNIEnv * e, jobject, jstring path, jint room, jint most, jint threads) {
    auto * h = new Held();
    llama_model_params m = llama_model_default_params();
    m.n_gpu_layers = 0;
    h->model = llama_model_load_from_file(text(e, path).c_str(), m);
    if (!h->model) {
        why = "model";
        drop(h);
        return 0;
    }
    h->vocab = llama_model_get_vocab(h->model);
    llama_context_params c = llama_context_default_params();
    c.n_ctx = room;
    c.n_batch = most;
    c.n_ubatch = most;
    c.n_threads = threads;
    c.n_threads_batch = threads;
    h->context = llama_init_from_model(h->model, c);
    if (h->context) h->batch = llama_batch_ext_init(h->context);
    if (!h->batch) {
        why = "memory";
        drop(h);
        return 0;
    }
    return reinterpret_cast<jlong>(h);
}

NATIVE(void, close)(JNIEnv *, jobject, jlong h) { drop(held(h)); }

NATIVE(jstring, architecture)(JNIEnv * e, jobject, jlong h) {
    char name[64] = {0};
    llama_model_meta_val_str(held(h)->model, "general.architecture", name, sizeof name);
    return e->NewStringUTF(name);
}

NATIVE(jint, room)(JNIEnv *, jobject, jlong h) { return static_cast<jint>(llama_n_ctx(held(h)->context)); }

NATIVE(jintArray, tokens)(JNIEnv * e, jobject, jlong h, jbyteArray s, jboolean marks) {
    const jsize n = e->GetArrayLength(s);
    std::string t(static_cast<size_t>(n), '\0');
    e->GetByteArrayRegion(s, 0, n, reinterpret_cast<jbyte *>(t.data()));
    std::vector<jint> out(static_cast<size_t>(n) + 8);
    const int k = llama_tokenize(held(h)->vocab, t.data(), n, out.data(), static_cast<int>(out.size()), false, marks);
    out.resize(static_cast<size_t>(k > 0 ? k : 0));
    return ints(e, out);
}

NATIVE(jbyteArray, bytes)(JNIEnv * e, jobject, jlong h, jint token, jboolean marks) {
    char b[512];
    const int n = llama_token_to_piece(held(h)->vocab, token, b, sizeof b, 0, marks);
    return bytes(e, b, static_cast<size_t>(n > 0 ? n : 0));
}

NATIVE(jboolean, ends)(JNIEnv *, jobject, jlong h, jint token) { return llama_vocab_is_eog(held(h)->vocab, token); }

NATIVE(jintArray, lasts)(JNIEnv * e, jobject, jlong h) { return ints(e, {llama_vocab_eos(held(h)->vocab), llama_vocab_eot(held(h)->vocab)}); }

// Reads some tokens that follow the `from` that were read before.
NATIVE(jboolean, feed)(JNIEnv * e, jobject, jlong handle, jintArray tokens, jint from) {
    Held * h = held(handle);
    const jsize n = e->GetArrayLength(tokens);
    std::vector<jint> t(static_cast<size_t>(n));
    e->GetIntArrayRegion(tokens, 0, n, t.data());
    llama_batch_ext_clear(h->batch);
    for (jsize i = 0; i < n; i++) {
        const int32_t at = llama_batch_ext_add_token(h->batch, 0, t[static_cast<size_t>(i)]);
        if (at < 0) return false;
        const llama_pos place = from + i;
        llama_batch_ext_set_pos(h->batch, at, &place);
        if (i == n - 1) llama_batch_ext_set_output_logits(h->batch, at, true);
    }
    return llama_process(h->context, LLAMA_PROCESS_TYPE_DECODE, h->batch) == 0;
}

NATIVE(void, clear)(JNIEnv *, jobject, jlong h) { llama_memory_clear(llama_get_memory(held(h)->context), true); }

// The part of its memory that cannot simply be cut.
NATIVE(jbyteArray, remember)(JNIEnv * e, jobject, jlong handle) {
    llama_context * c = held(handle)->context;
    std::vector<uint8_t> s(llama_state_seq_get_size_ext(c, 0, LLAMA_STATE_SEQ_FLAGS_PARTIAL_ONLY));
    if (llama_state_seq_get_data_ext(c, s.data(), s.size(), 0, LLAMA_STATE_SEQ_FLAGS_PARTIAL_ONLY) != s.size()) return nullptr;
    return bytes(e, s.data(), s.size());
}

NATIVE(jboolean, rewind)(JNIEnv * e, jobject, jlong handle, jbyteArray state, jint count) {
    llama_context * c = held(handle)->context;
    std::vector<uint8_t> s(static_cast<size_t>(e->GetArrayLength(state)));
    e->GetByteArrayRegion(state, 0, static_cast<jsize>(s.size()), reinterpret_cast<jbyte *>(s.data()));
    return llama_state_seq_set_data_ext(c, s.data(), s.size(), 0, LLAMA_STATE_SEQ_FLAGS_PARTIAL_ONLY) == s.size() && llama_memory_seq_rm(llama_get_memory(c), 0, count, -1);
}

NATIVE(jlong, sampler)(JNIEnv * e, jobject, jlong h, jfloat again, jint best, jfloat share, jfloat heat, jint seed, jintArray never) {
    const int32_t all = llama_vocab_n_tokens(held(h)->vocab);
    llama_sampler * s = llama_sampler_chain_init(llama_sampler_chain_default_params());
    std::vector<jint> no(static_cast<size_t>(e->GetArrayLength(never)));
    e->GetIntArrayRegion(never, 0, static_cast<jsize>(no.size()), no.data());
    if (!no.empty()) {
        std::vector<llama_logit_bias> bias;
        for (jint t : no) bias.push_back({t, -INFINITY});
        llama_sampler_chain_add(s, llama_sampler_init_logit_bias(all, static_cast<int32_t>(bias.size()), bias.data()));
    }
    if (again != 1.0f) llama_sampler_chain_add(s, llama_sampler_init_penalties(all, 256, again, 0, 0));
    llama_sampler_chain_add(s, llama_sampler_init_top_k(best));
    llama_sampler_chain_add(s, llama_sampler_init_top_p(share, 1));
    llama_sampler_chain_add(s, llama_sampler_init_temp(heat));
    llama_sampler_chain_add(s, llama_sampler_init_dist(static_cast<uint32_t>(seed)));
    return reinterpret_cast<jlong>(s);
}

NATIVE(jint, choose)(JNIEnv *, jobject, jlong h, jlong s) { return llama_sampler_sample(reinterpret_cast<llama_sampler *>(s), held(h)->context, -1); }

NATIVE(void, drop)(JNIEnv *, jobject, jlong s) { llama_sampler_free(reinterpret_cast<llama_sampler *>(s)); }
