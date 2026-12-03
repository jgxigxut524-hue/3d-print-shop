import { initializeApp } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-app.js";
import { getFirestore, collection, addDoc, getDocs, doc, updateDoc, query, orderBy } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";

// ============ CONFIG (YAHAN APNI DETAILS DAALEIN) ============
// For Firebase JS SDK v7.20.0 and later, measurementId is optional
const firebaseConfig = {
  apiKey: "AIzaSyBs95I-w1YU3jCQl2n-Al9NO7vQ36FHy7g",
  authDomain: "voxelora-123fc.firebaseapp.com",
  projectId: "voxelora-123fc",
  storageBucket: "voxelora-123fc.firebasestorage.app",
  messagingSenderId: "693907486939",
  appId: "1:693907486939:web:eaafdd729a1699b7a174fe",
  measurementId: "G-XVE0J3F5ZY"
};

const WORKER_URL = "https://voxelora-upload.abhaydehru95.workers.dev"; // Cloudflare Worker URL
// R2 bucket private rahega; files Worker ke through access hongi. Public R2 URL ki zaroorat nahi.
const OWNER_UID = "hDimgW3TTxe0teRuKFyIHbS9N4b2"; // Firebase Console > Auth se copy karein

// ============ INIT ============
export const app = initializeApp(firebaseConfig);
export const db = getFirestore(app);
export const auth = getAuth(app);

// ============ AUTH HELPERS ============
export function onUserChange(callback) {
    return onAuthStateChanged(auth, callback);
}

export function isOwner(user) {
    return user && user.uid === OWNER_UID;
}

export async function loginUser(email, password) {
    return signInWithEmailAndPassword(auth, email, password);
}

export async function registerUser(email, password) {
    return createUserWithEmailAndPassword(auth, email, password);
}

export async function logoutUser() {
    return signOut(auth);
}

// ============ PRIVATE R2 UPLOAD / DOWNLOAD ============
export async function uploadToR2(file, folder = 'misc') {
    const user = auth.currentUser;
    if (!user) throw new Error('Upload ke liye pehle login karein');
    if (!(file instanceof File)) throw new Error('Valid file select karein');

    const allowedFolders = ['products', 'payments', 'custom'];
    if (!allowedFolders.includes(folder)) throw new Error('Invalid upload category');

    const token = await user.getIdToken();
    const form = new FormData();
    form.append('file', file, file.name);
    form.append('folder', folder);

    const response = await fetch(WORKER_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `Upload fail hua (${response.status})`);
    if (!result.key) throw new Error('Worker ne file key return nahi ki');
    return result.key;
}

export async function getR2File(key) {
    if (!key || typeof key !== 'string') throw new Error('File key missing hai');
    const headers = {};
    // Product model files storefront preview ke liye publicly readable hain.
    // Payments/custom uploads ke liye Firebase login token zaroori hai.
    if (!key.startsWith('products/')) {
        const user = auth.currentUser;
        if (!user) throw new Error('Private file dekhne ke liye login karein');
        headers.Authorization = `Bearer ${await user.getIdToken()}`;
    }
    const response = await fetch(`${WORKER_URL}?key=${encodeURIComponent(key)}`, { headers });
    if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || `File load nahi hui (${response.status})`);
    }
    return response.blob();
}

// ============ CART ============
export function getCart() {
    return JSON.parse(localStorage.getItem('cart') || '[]');
}

export function saveCart(cart) {
    localStorage.setItem('cart', JSON.stringify(cart));
    updateCartCount();
}

export function addToCart(product) {
    const cart = getCart();
    cart.push(product);
    saveCart(cart);
    alert(`${product.name} cart mein add ho gaya!`);
}

export function updateCartCount() {
    const el = document.getElementById('cartCount');
    if (el) el.textContent = getCart().length;
}

// ============ 3D VIEWER ============
export async function render3DModel(containerId, modelUrl, fileType) {
    const container = document.getElementById(containerId);
    if (!container) return;
    
    const THREE = await import('https://cdn.skypack.dev/three@0.160.0');
    
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xf5f5f5);
    
    const camera = new THREE.PerspectiveCamera(45, container.clientWidth / container.clientHeight, 0.1, 5000);
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.setPixelRatio(window.devicePixelRatio);
    container.innerHTML = '';
    container.appendChild(renderer.domElement);
    
    scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 2));
    const dirLight = new THREE.DirectionalLight(0xffffff, 1.5);
    dirLight.position.set(2, 3, 2);
    scene.add(dirLight);
    const dirLight2 = new THREE.DirectionalLight(0xffffff, 0.8);
    dirLight2.position.set(-2, -1, -2);
    scene.add(dirLight2);

    let object3D = null;
    const ext = (fileType || '').toLowerCase();
    let resolvedModelUrl = modelUrl;
    let temporaryObjectUrl = null;
    
    try {
        if (typeof modelUrl === 'string' && !/^https?:\/\//i.test(modelUrl)) {
            const modelBlob = await getR2File(modelUrl);
            temporaryObjectUrl = URL.createObjectURL(modelBlob);
            resolvedModelUrl = temporaryObjectUrl;
        }
        if (ext === 'stl') {
            const { STLLoader } = await import('https://cdn.skypack.dev/three@0.160.0/examples/jsm/loaders/STLLoader.js');
            const loader = new STLLoader();
            object3D = await new Promise((resolve, reject) => {
                loader.load(resolvedModelUrl, (geometry) => {
                    const material = new THREE.MeshStandardMaterial({ color: 0x667eea, metalness: 0.2, roughness: 0.5 });
                    resolve(new THREE.Mesh(geometry, material));
                }, undefined, reject);
            });
        } else if (ext === 'obj') {
            const { OBJLoader } = await import('https://cdn.skypack.dev/three@0.160.0/examples/jsm/loaders/OBJLoader.js');
            const loader = new OBJLoader();
            object3D = await new Promise((resolve, reject) => {
                loader.load(resolvedModelUrl, resolve, undefined, reject);
            });
        } else if (ext === '3mf') {
            const { ThreeMFLoader } = await import('https://cdn.skypack.dev/three@0.160.0/examples/jsm/loaders/3MFLoader.js');
            const loader = new ThreeMFLoader();
            object3D = await new Promise((resolve, reject) => {
                loader.load(resolvedModelUrl, resolve, undefined, reject);
            });
        } else {
            container.innerHTML = '<p style="padding:20px;">3D preview available nahi hai is file type ke liye</p>';
            return;
        }

        if (temporaryObjectUrl) {
            if (container.dataset.modelObjectUrl) URL.revokeObjectURL(container.dataset.modelObjectUrl);
            container.dataset.modelObjectUrl = temporaryObjectUrl;
        }
        scene.add(object3D);
        
        // Auto-fit camera
        const box = new THREE.Box3().setFromObject(object3D);
        const size = box.getSize(new THREE.Vector3()).length();
        const center = box.getCenter(new THREE.Vector3());
        
        object3D.position.sub(center);
        camera.position.set(size * 0.8, size * 0.6, size * 1.2);
        camera.lookAt(0, 0, 0);
        
        // Simple rotation
        let isDragging = false, prevX = 0, prevY = 0;
        renderer.domElement.addEventListener('mousedown', (e) => { isDragging = true; prevX = e.clientX; prevY = e.clientY; });
        window.addEventListener('mouseup', () => isDragging = false);
        window.addEventListener('mousemove', (e) => {
            if (!isDragging || !object3D) return;
            const dx = e.clientX - prevX;
            const dy = e.clientY - prevY;
            object3D.rotation.y += dx * 0.01;
            object3D.rotation.x += dy * 0.01;
            prevX = e.clientX; prevY = e.clientY;
        });
        
        // Auto rotate
        let autoRotate = true;
        renderer.domElement.addEventListener('mousedown', () => autoRotate = false);
        
        function animate() {
            requestAnimationFrame(animate);
            if (autoRotate && object3D) object3D.rotation.y += 0.005;
            renderer.render(scene, camera);
        }
        animate();
        
        // Resize handling
        window.addEventListener('resize', () => {
            if (!container.clientWidth) return;
            camera.aspect = container.clientWidth / container.clientHeight;
            camera.updateProjectionMatrix();
            renderer.setSize(container.clientWidth, container.clientHeight);
        });
        
    } catch (err) {
        console.error('3D load error:', err);
        container.innerHTML = '<p style="padding:20px;color:#c00;">3D model load nahi ho paya</p>';
    }
}

// ============ HEADER AUTH UI ============
export function setupHeaderAuth() {
    const el = document.getElementById('authStatus');
    if (!el) return;
    
    onAuthStateChanged(auth, (user) => {
        if (user) {
            const owner = isOwner(user);
            el.innerHTML = `
                <span style="margin-right:10px;">👤 ${user.email} ${owner ? '<b style="color:#f4a261;">(Owner)</b>' : ''}</span>
                ${owner ? '<a href="admin.html" style="color:#f4a261;margin-right:10px;">Admin</a>' : ''}
                <button onclick="window.__logout()" style="background:#e63946;color:#fff;border:none;padding:6px 12px;border-radius:5px;cursor:pointer;">Logout</button>
            `;
        } else {
            el.innerHTML = `<a href="login.html" style="color:#fff;">Login / Register</a>`;
        }
    });
    
    window.__logout = () => logoutUser().then(() => location.href = 'index.html');
}

// Init cart count on load
updateCartCount();