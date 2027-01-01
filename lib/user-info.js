// Payload user TikTok bisa datang dalam beberapa bentuk (proto v1/v2/v3),
// jadi foto profil dibaca dari semua kemungkinan field.

function imageUrl(value) {
    if (!value) {
        return '';
    }
    if (typeof value === 'string') {
        return value.trim();
    }
    if (Array.isArray(value)) {
        for (const item of value) {
            const url = imageUrl(item);
            if (url) {
                return url;
            }
        }
        return '';
    }
    for (const key of ['urlList', 'urls', 'url']) {
        const url = imageUrl(value[key]);
        if (url) {
            return url;
        }
    }
    return '';
}

function profilePictureOf(user) {
    if (!user) {
        return '';
    }
    const candidates = [
        user.avatarMedium,
        user.avatarThumb,
        user.avatarLarge,
        user.avatarUrl,
        user.profilePictureUrl,
        user.profilePictureLarge,
        user.profilePictureMedium,
        user.profilePicture,
        user.avatar
    ];
    for (const candidate of candidates) {
        const url = imageUrl(candidate);
        if (url) {
            // halaman sering disajikan lewat https, gambar http diblokir browser
            return url.replace(/^http:\/\//, 'https://');
        }
    }
    return '';
}

function userInfo(user) {
    if (!user) {
        return { uniqueId: 'unknown', displayName: '', profilePictureUrl: '' };
    }
    const displayName = String(user.nickname || user.displayName || '').trim();
    return {
        uniqueId: user.uniqueId || user.displayId || user.nickname || String(user.id || user.userId || 'unknown'),
        displayName,
        profilePictureUrl: profilePictureOf(user)
    };
}

module.exports = { imageUrl, profilePictureOf, userInfo };
