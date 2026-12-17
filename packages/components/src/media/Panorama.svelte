<script lang="ts" module>
	export interface Hotspot {
		/** Where the hotspot sits on the sphere, in degrees (pitch = up/down, yaw = left/right) */
		position: { pitch: number; yaw: number };
		/** Text shown for the hotspot */
		label?: string;
		/** Arbitrary user data attached to the hotspot (passed back in click callbacks) */
		data?: Record<string, unknown>;
	}

	/** Result of the one-time WebGL probe, shared by every Panorama on the page */
	let webgl_support: boolean | undefined;
</script>

<script lang="ts">
	import { untrack } from 'svelte';
	import { wheelZooms } from './carousel.js';
	import { DelightError, ripple } from '@delightstack/utilities';
	import Button from '../actions/Button.svelte';

	/* ── Minimal Three.js type surface ───────────────────────── */

	interface ThreeVector2 {
		x: number;
		y: number;
	}

	interface ThreeVector3 {
		x: number;
		y: number;
		z: number;
		clone(): ThreeVector3;
		normalize(): ThreeVector3;
		project(camera: ThreeCamera): ThreeVector3;
		dot(v: ThreeVector3): number;
	}

	interface ThreeTexture {
		colorSpace: string;
		dispose(): void;
	}

	interface ThreeMaterial {
		map: ThreeTexture | null;
		needsUpdate: boolean;
		dispose(): void;
	}

	interface ThreeMesh {
		// no methods/properties used directly
	}

	interface ThreeGeometry {
		dispose(): void;
	}

	interface ThreeCamera {
		position: { set(x: number, y: number, z: number): void };
		fov: number;
		aspect: number;
		lookAt(x: number, y: number, z: number): void;
		updateProjectionMatrix(): void;
		getWorldDirection(target: ThreeVector3): ThreeVector3;
	}

	interface ThreeRenderer {
		forceContextLoss(): void;
		setSize(width: number, height: number): void;
		setPixelRatio(ratio: number): void;
		getSize(target: ThreeVector2): ThreeVector2;
		render(scene: ThreeScene, camera: ThreeCamera): void;
		dispose(): void;
	}

	interface ThreeScene {
		add(object: ThreeMesh): void;
	}

	interface ThreeTextureLoader {
		load(
			url: string,
			onLoad: (texture: ThreeTexture) => void,
			onProgress: undefined,
			onError: (err: unknown) => void,
		): void;
	}

	interface ThreeModule {
		Scene: new () => ThreeScene;
		PerspectiveCamera: new (
			fov: number,
			aspect: number,
			near: number,
			far: number,
		) => ThreeCamera;
		WebGLRenderer: new (params: {
			canvas: HTMLCanvasElement;
			antialias: boolean;
		}) => ThreeRenderer;
		SphereGeometry: new (
			radius: number,
			widthSegments: number,
			heightSegments: number,
		) => ThreeGeometry;
		MeshBasicMaterial: new (params: { map: ThreeTexture; side: number }) => ThreeMaterial;
		Mesh: new (geometry: ThreeGeometry, material: ThreeMaterial) => ThreeMesh;
		TextureLoader: new () => ThreeTextureLoader;
		Vector2: new () => ThreeVector2;
		Vector3: new (x?: number, y?: number, z?: number) => ThreeVector3;
		SRGBColorSpace: string;
		BackSide: number;
	}

	const DEG2RAD = Math.PI / 180;
	const FOV_MIN = 30;
	const FOV_MAX = 120;
	const AUTO_RESUME_DELAY = 3000;
	const INERTIA_DAMPING = 0.92;
	/** How far a press on a hotspot moves before it is a drag of the view (px) */
	const HOTSPOT_DRAG_SLOP = 4;
	const VIEWCHANGE_THROTTLE = 50;

	const propId = $props.id();

	let {
		/** Equirectangular panorama image URL */
		src,

		/** Starting camera orientation in degrees */
		initial_view = { pitch: 0, yaw: 0 },

		/** Field of view in degrees */
		fov = 75,

		/** Gentle continuous rotation */
		auto_rotate = false,

		/** Rotation speed multiplier */
		auto_rotate_speed = 1,

		/** Show zoom/fullscreen buttons */
		show_controls = true,

		/** Whether the panorama is being rendered inside an embedded context
		 *  (Carousel/Gallery). When true, controls are hidden, keyboard text
		 *  selection is disabled, and the canvas is rendered at lower DPR for
		 *  better performance. */
		embedded = false,

		/** Enable drag/touch/scroll interaction */
		interactive = true,

		/** Zoom on the mouse wheel. Turn it off for a panorama inside a scrolling
		 *  page: the wheel then scrolls past it, and a pinch or Ctrl + wheel zooms. */
		wheel_zoom = true,

		/** Enable device orientation control on mobile */
		gyroscope = false,

		/** Interactive markers in the panorama */
		hotspots = [] as Hotspot[],

		/** Static image URL when WebGL unavailable */
		fallback = undefined as string | undefined,

		/** Show loading skeleton */
		skeleton = false,

		/** Element ID */
		id = propId,

		/** Additional CSS classes */
		class: class_name = '',

		/** Bindable root element reference */
		element = $bindable(undefined as HTMLElement | undefined),

		/** Camera changed */
		onviewchange = undefined as
			| undefined
			| ((detail: { pitch: number; yaw: number; fov: number }) => void),

		/** Hotspot clicked */
		onhotspotclick = undefined as undefined | ((detail: { hotspot: Hotspot }) => void),

		/** Panorama ready */
		onload = undefined as undefined | (() => void),

		/** Failed to load */
		onerror = undefined as undefined | ((detail: { error: Error }) => void),
	}: {
		src: string;
		initial_view?: { pitch: number; yaw: number };
		fov?: number;
		auto_rotate?: boolean;
		auto_rotate_speed?: number;
		show_controls?: boolean;
		embedded?: boolean;
		interactive?: boolean;
		wheel_zoom?: boolean;
		gyroscope?: boolean;
		hotspots?: Hotspot[];
		fallback?: string;
		skeleton?: boolean;
		id?: string;
		class?: string;
		element?: HTMLElement | undefined;
		onviewchange?: (detail: { pitch: number; yaw: number; fov: number }) => void;
		onhotspotclick?: (detail: { hotspot: Hotspot }) => void;
		onload?: () => void;
		onerror?: (detail: { error: Error }) => void;
	} = $props();

	/* ── State ────────────────────────────────────────────────── */

	let canvas_el: HTMLCanvasElement | undefined = $state(undefined);
	let has_webgl = $state(true);
	let loaded = $state(false);
	let loading = $state(true);
	let error_state = $state(false);

	// Seeded once from the initial props on purpose — user interaction
	// (drag/zoom) owns these afterwards.
	let current_pitch = $state(untrack(() => initial_view.pitch));
	let current_yaw = $state(untrack(() => initial_view.yaw));
	let current_fov = $state(untrack(() => fov));
	let is_fullscreen = $state(false);

	// Hotspots that already played their intro pulse. Deliberately not
	// reactive: it is read when a hotspot button mounts (they unmount while
	// off-screen), and the pulse has finished by the time it changes.
	const revealed_hotspots = new WeakSet<Hotspot>();

	// Hotspot screen positions: [x, y, visible]
	let hotspot_positions = $state<{ x: number; y: number; visible: boolean }[]>([]);

	/* ── Internals (not reactive) ─────────────────────────────── */

	let three: ThreeModule | undefined;
	let renderer: ThreeRenderer | undefined;
	let scene: ThreeScene | undefined;
	let camera: ThreeCamera | undefined;
	let sphere_mesh: ThreeMesh | undefined;
	let texture: ThreeTexture | undefined;
	let material: ThreeMaterial | undefined;
	let geometry: ThreeGeometry | undefined;

	let animation_frame_id = 0;
	let is_dragging = $state(false);
	/** A drag that started on a hotspot: captured once it moves, so a tap stays its click */
	let capture_on_move = false;
	let drag_start_x = 0;
	let drag_start_y = 0;
	let drag_start_yaw = 0;
	let drag_start_pitch = 0;
	let velocity_x = 0;
	let velocity_y = 0;
	let last_move_x = 0;
	let last_move_y = 0;
	let last_move_time = 0;
	let auto_rotate_paused = false;
	let auto_rotate_resume_timer: ReturnType<typeof setTimeout> | undefined;
	let last_viewchange_time = 0;
	let viewchange_timer: ReturnType<typeof setTimeout> | undefined;
	let intersection_observer: IntersectionObserver | undefined;
	let is_visible = true;
	let prefers_reduced_motion = false;
	let gyro_enabled = false;
	let gyro_initial_alpha: number | null = null;
	let gyro_initial_beta: number | null = null;

	/* ── WebGL check ──────────────────────────────────────────── */

	function checkWebGL(): boolean {
		// Probe once per page: every probe holds a real GL context until it is
		// collected, and browsers cap how many can be alive at once.
		if (webgl_support !== undefined) return webgl_support;
		try {
			const test_canvas = document.createElement('canvas');
			const ctx = (test_canvas.getContext('webgl') ||
				test_canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null;
			ctx?.getExtension('WEBGL_lose_context')?.loseContext();
			webgl_support = !!ctx;
		} catch {
			webgl_support = false;
		}
		return webgl_support;
	}

	/* ── Reduced motion ───────────────────────────────────────── */

	function checkReducedMotion(): boolean {
		return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
	}

	/* ── Camera orientation helpers ───────────────────────────── */

	function updateCameraRotation() {
		if (!camera) return;
		// Clamp pitch to avoid flipping
		current_pitch = Math.max(-85, Math.min(85, current_pitch));

		const phi = (90 - current_pitch) * DEG2RAD;
		const theta = current_yaw * DEG2RAD;

		const target_x = 500 * Math.sin(phi) * Math.cos(theta);
		const target_y = 500 * Math.cos(phi);
		const target_z = 500 * Math.sin(phi) * Math.sin(theta);

		camera.lookAt(target_x, target_y, target_z);
		requestRender();
	}

	function emitViewChange() {
		if (!onviewchange) return;
		const now = performance.now();
		const wait = VIEWCHANGE_THROTTLE - (now - last_viewchange_time);
		if (wait > 0) {
			// Inside the throttle window: send the latest view when it ends, so the
			// last view the app hears of is where the camera stopped.
			viewchange_timer ??= setTimeout(() => {
				viewchange_timer = undefined;
				emitViewChange();
			}, wait);
			return;
		}
		clearTimeout(viewchange_timer);
		viewchange_timer = undefined;
		last_viewchange_time = now;
		onviewchange({
			pitch: Math.round(current_pitch * 100) / 100,
			yaw: Math.round(current_yaw * 100) / 100,
			fov: Math.round(current_fov * 100) / 100,
		});
	}

	/* ── Interaction handlers ─────────────────────────────────── */

	function pauseAutoRotate() {
		auto_rotate_paused = true;
		clearTimeout(auto_rotate_resume_timer);
		auto_rotate_resume_timer = setTimeout(() => {
			auto_rotate_paused = false;
			requestRender();
		}, AUTO_RESUME_DELAY);
	}

	function handlePointerDown(e: PointerEvent) {
		if (!interactive) return;
		capture_on_move = e.currentTarget !== canvas_el;
		is_dragging = true;
		drag_start_x = e.clientX;
		drag_start_y = e.clientY;
		drag_start_yaw = current_yaw;
		drag_start_pitch = current_pitch;
		velocity_x = 0;
		velocity_y = 0;
		last_move_x = e.clientX;
		last_move_y = e.clientY;
		last_move_time = performance.now();
		pauseAutoRotate();
		if (!capture_on_move) canvas_el?.setPointerCapture(e.pointerId);
	}

	function handlePointerMove(e: PointerEvent) {
		if (!is_dragging || !interactive) return;
		const now = performance.now();
		const dt = Math.max(1, now - last_move_time);
		const dx = e.clientX - drag_start_x;
		const dy = e.clientY - drag_start_y;
		if (capture_on_move) {
			if (Math.hypot(dx, dy) < HOTSPOT_DRAG_SLOP) return;
			// A drag now, not a press on the hotspot: the canvas takes the pointer, and
			// the hotspot gets no click
			capture_on_move = false;
			canvas_el?.setPointerCapture(e.pointerId);
		}

		velocity_x = (e.clientX - last_move_x) / dt;
		velocity_y = (e.clientY - last_move_y) / dt;
		last_move_x = e.clientX;
		last_move_y = e.clientY;
		last_move_time = now;

		const scale = current_fov / 1000;
		current_yaw = drag_start_yaw - dx * scale;
		current_pitch = drag_start_pitch + dy * scale;
		updateCameraRotation();
		emitViewChange();
	}

	function handlePointerUp(e: PointerEvent) {
		if (!is_dragging) return;
		is_dragging = false;
		capture_on_move = false;
		if (canvas_el?.hasPointerCapture(e.pointerId))
			canvas_el.releasePointerCapture(e.pointerId);

		// Start inertia unless reduced motion
		if (!prefers_reduced_motion) {
			applyInertia();
		}
	}

	function applyInertia() {
		if (Math.abs(velocity_x) < 0.001 && Math.abs(velocity_y) < 0.001) return;

		const scale = current_fov / 1000;
		current_yaw -= velocity_x * 16 * scale;
		current_pitch += velocity_y * 16 * scale;
		velocity_x *= INERTIA_DAMPING;
		velocity_y *= INERTIA_DAMPING;
		updateCameraRotation();
		emitViewChange();

		if (Math.abs(velocity_x) > 0.001 || Math.abs(velocity_y) > 0.001) {
			requestAnimationFrame(applyInertia);
		}
	}

	function handleWheel(e: WheelEvent) {
		if (!interactive || !wheelZooms(e, wheel_zoom, is_fullscreen)) return;
		e.preventDefault();
		const delta = e.deltaY > 0 ? 5 : -5;
		current_fov = Math.max(FOV_MIN, Math.min(FOV_MAX, current_fov + delta));
		if (camera) {
			camera.fov = current_fov;
			camera.updateProjectionMatrix();
			requestRender();
		}
		pauseAutoRotate();
		emitViewChange();
	}

	/* ── Touch zoom (pinch) ───────────────────────────────────── */

	let pinch_start_distance = 0;
	let pinch_start_fov = 0;

	function getTouchDistance(e: TouchEvent): number {
		if (e.touches.length < 2) return 0;
		const dx = e.touches[0].clientX - e.touches[1].clientX;
		const dy = e.touches[0].clientY - e.touches[1].clientY;
		return Math.sqrt(dx * dx + dy * dy);
	}

	function handleTouchStart(e: TouchEvent) {
		if (e.touches.length === 2) {
			pinch_start_distance = getTouchDistance(e);
			pinch_start_fov = current_fov;
		}
	}

	function handleTouchMove(e: TouchEvent) {
		if (!interactive || e.touches.length < 2) return;
		e.preventDefault();
		const dist = getTouchDistance(e);
		if (pinch_start_distance > 0 && dist > 0) {
			const scale = pinch_start_distance / dist;
			current_fov = Math.max(FOV_MIN, Math.min(FOV_MAX, pinch_start_fov * scale));
			if (camera) {
				camera.fov = current_fov;
				camera.updateProjectionMatrix();
				requestRender();
			}
			emitViewChange();
		}
	}

	function handleTouchEnd() {
		pinch_start_distance = 0;
	}

	/* ── Keyboard ─────────────────────────────────────────────── */

	function handleKeyDown(e: KeyboardEvent) {
		if (!interactive) return;
		const PAN_STEP = 5;

		switch (e.key) {
			case 'ArrowLeft':
				e.preventDefault();
				current_yaw -= PAN_STEP;
				updateCameraRotation();
				emitViewChange();
				pauseAutoRotate();
				break;
			case 'ArrowRight':
				e.preventDefault();
				current_yaw += PAN_STEP;
				updateCameraRotation();
				emitViewChange();
				pauseAutoRotate();
				break;
			case 'ArrowUp':
				e.preventDefault();
				current_pitch += PAN_STEP;
				updateCameraRotation();
				emitViewChange();
				pauseAutoRotate();
				break;
			case 'ArrowDown':
				e.preventDefault();
				current_pitch -= PAN_STEP;
				updateCameraRotation();
				emitViewChange();
				pauseAutoRotate();
				break;
			case '+':
			case '=':
				e.preventDefault();
				zoomIn();
				break;
			case '-':
				e.preventDefault();
				zoomOut();
				break;
			case 'Home':
				e.preventDefault();
				resetView();
				break;
			case ' ':
				e.preventDefault();
				auto_rotate_paused = !auto_rotate_paused;
				requestRender();
				break;
		}
	}

	/* ── Control actions ──────────────────────────────────────── */

	function zoomIn() {
		animateFovTo(Math.max(FOV_MIN, current_fov - 15));
	}

	function zoomOut() {
		animateFovTo(Math.min(FOV_MAX, current_fov + 15));
	}

	/**
	 * Double-click / double-tap toggles between the initial `fov` and a
	 * zoomed-in fov. If the user has already zoomed in via wheel/pinch,
	 * the double-click resets to initial. The change is animated over
	 * ~300ms to give physical-feeling zoom.
	 */
	let fov_tween_raf = 0;
	function animateFovTo(target: number, duration_ms = 300) {
		if (fov_tween_raf) cancelAnimationFrame(fov_tween_raf);
		const start = current_fov;
		const delta = target - start;
		const t0 = performance.now();
		const step = (now: number) => {
			const t = Math.min(1, (now - t0) / duration_ms);
			// easeOutCubic — fast start, gentle settle (feels like physical inertia)
			const eased = 1 - Math.pow(1 - t, 3);
			current_fov = start + delta * eased;
			if (camera) {
				camera.fov = current_fov;
				camera.updateProjectionMatrix();
				requestRender();
			}
			emitViewChange();
			if (t < 1) {
				fov_tween_raf = requestAnimationFrame(step);
			} else {
				fov_tween_raf = 0;
			}
		};
		fov_tween_raf = requestAnimationFrame(step);
	}

	function handleDoubleClick(e: MouseEvent) {
		if (!interactive) return;
		e.preventDefault();
		// Zoom in to roughly 1/3 of initial — closer than half feels noticeably
		// punchy without crossing the FOV_MIN boundary (30°) for typical
		// initial fovs (40-90°).
		const zoomed_fov = Math.max(FOV_MIN, fov * 0.35);
		// Consider "zoomed in" if current is meaningfully below initial.
		const is_zoomed_in = current_fov < fov - 0.5;
		const target = is_zoomed_in ? fov : zoomed_fov;
		pauseAutoRotate();
		animateFovTo(target);
	}

	function resetView() {
		// Stop a zoom still animating and a fling still coasting, or they carry on
		// past the reset (Home right after + or - would end zoomed).
		if (fov_tween_raf) cancelAnimationFrame(fov_tween_raf);
		fov_tween_raf = 0;
		velocity_x = 0;
		velocity_y = 0;
		current_pitch = initial_view.pitch;
		current_yaw = initial_view.yaw;
		current_fov = fov;
		if (camera) {
			camera.fov = current_fov;
			camera.updateProjectionMatrix();
			requestRender();
		}
		updateCameraRotation();
		emitViewChange();
	}

	function toggleFullscreen() {
		if (!element) return;
		if (document.fullscreenElement) {
			document.exitFullscreen();
		} else {
			element.requestFullscreen();
		}
	}

	/* ── Hotspot projection ───────────────────────────────────── */

	function projectHotspots() {
		if (!camera || !renderer || !three) {
			hotspot_positions = hotspots.map(() => ({
				x: 0,
				y: 0,
				visible: false,
			}));
			return;
		}

		const size = renderer.getSize(new three.Vector2());
		const half_w = size.x / 2;
		const half_h = size.y / 2;

		hotspot_positions = hotspots.map((hs) => {
			const phi = (90 - hs.position.pitch) * DEG2RAD;
			const theta = hs.position.yaw * DEG2RAD;

			const x = 500 * Math.sin(phi) * Math.cos(theta);
			const y = 500 * Math.cos(phi);
			const z = 500 * Math.sin(phi) * Math.sin(theta);

			const pos = new three!.Vector3(x, y, z);

			// Check if behind camera using dot product
			const cam_dir = new three!.Vector3();
			camera!.getWorldDirection(cam_dir);
			const to_hotspot = pos.clone().normalize();
			const dot = cam_dir.dot(to_hotspot);

			if (dot < 0) {
				return { x: 0, y: 0, visible: false };
			}

			// Project to screen
			const projected = pos.clone().project(camera!);
			const screen_x = projected.x * half_w + half_w;
			const screen_y = -(projected.y * half_h) + half_h;

			const in_bounds =
				screen_x >= -50 &&
				screen_x <= size.x + 50 &&
				screen_y >= -50 &&
				screen_y <= size.y + 50;

			return { x: screen_x, y: screen_y, visible: in_bounds };
		});
	}

	/* ── Gyroscope ────────────────────────────────────────────── */

	function handleDeviceOrientation(e: DeviceOrientationEvent) {
		if (!gyro_enabled) return;
		if (e.alpha === null || e.beta === null || e.gamma === null) return;

		if (gyro_initial_alpha === null) {
			gyro_initial_alpha = e.alpha;
			gyro_initial_beta = e.beta;
		}

		// Map device orientation to panorama view
		current_yaw = initial_view.yaw + (e.alpha - gyro_initial_alpha!) * -1;
		current_pitch = initial_view.pitch + (e.beta - gyro_initial_beta!) * -1;
		current_pitch = Math.max(-85, Math.min(85, current_pitch));

		updateCameraRotation();
		emitViewChange();
	}

	async function enableGyroscope() {
		if (!gyroscope) return;

		// Check if device orientation is available
		if (typeof DeviceOrientationEvent === 'undefined') return;

		// iOS 13+ requires permission
		const DOE = DeviceOrientationEvent as typeof DeviceOrientationEvent & {
			requestPermission?: () => Promise<string>;
		};
		if (typeof DOE.requestPermission === 'function') {
			try {
				const permission = await DOE.requestPermission();
				if (permission !== 'granted') return;
			} catch {
				return;
			}
		}

		gyro_enabled = true;
		window.addEventListener('deviceorientation', handleDeviceOrientation);
	}

	/* ── Rendering ────────────────────────────────────────────── */

	/**
	 * Draws on demand: one frame per change (view, fov, size, texture), so a
	 * still panorama costs nothing. Auto-rotate keeps it going by changing the
	 * view every frame.
	 */
	function requestRender() {
		if (animation_frame_id || !renderer) return;
		animation_frame_id = requestAnimationFrame(renderFrame);
	}

	function renderFrame() {
		animation_frame_id = 0;
		if (!is_visible || !renderer || !scene || !camera) return;

		// Auto-rotate (updateCameraRotation schedules the next frame)
		if (auto_rotate && !auto_rotate_paused && !is_dragging && !prefers_reduced_motion) {
			current_yaw += 0.02 * auto_rotate_speed;
			updateCameraRotation();
			emitViewChange();
		}

		// Project hotspots
		if (hotspots.length > 0) {
			projectHotspots();
		}

		renderer.render(scene, camera);
	}

	/* ── Resize handling ──────────────────────────────────────── */

	function handleResize() {
		if (!canvas_el || !renderer || !camera) return;
		const container = canvas_el.parentElement;
		if (!container) return;

		const width = container.clientWidth;
		const height = container.clientHeight;
		const dpr = embedded
			? Math.min(window.devicePixelRatio || 1, 1.5)
			: window.devicePixelRatio || 1;

		renderer.setSize(width, height);
		renderer.setPixelRatio(dpr);
		camera.aspect = width / height;
		camera.updateProjectionMatrix();
		requestRender();
	}

	/* ── Fullscreen change ────────────────────────────────────── */

	function handleFullscreenChange() {
		is_fullscreen = !!document.fullscreenElement;
		// Give the browser a tick to update layout before resizing
		requestAnimationFrame(handleResize);
	}

	/* ── Initialize Three.js ──────────────────────────────────── */

	async function initialize(session: { cancelled: boolean }) {
		if (!canvas_el) return;

		loading = true;
		error_state = false;

		try {
			// @ts-ignore — three is an optional peer dependency
			const three_import: ThreeModule = await import('three');
			// Unmounted (or the canvas changed) while three was loading
			if (session.cancelled) return;
			three = three_import;
		} catch (err) {
			if (session.cancelled) return;
			error_state = true;
			loading = false;
			onerror?.({
				error: new DelightError('Failed to load Three.js. Ensure "three" is installed.'),
			});
			return;
		}

		const three_module = three;
		if (!three_module) return;

		const container = canvas_el.parentElement;
		if (!container) return;

		const width = container.clientWidth;
		const height = container.clientHeight;
		const dpr = embedded
			? Math.min(window.devicePixelRatio || 1, 1.5)
			: window.devicePixelRatio || 1;

		// Scene
		scene = new three_module.Scene();

		// Camera
		camera = new three_module.PerspectiveCamera(current_fov, width / height, 1, 1100);
		camera.position.set(0, 0, 0);

		// Renderer
		renderer = new three_module.WebGLRenderer({
			canvas: canvas_el,
			antialias: false,
		});
		renderer.setSize(width, height);
		renderer.setPixelRatio(dpr);

		// Sphere geometry
		geometry = new three_module.SphereGeometry(500, 60, 40);

		// Load texture
		const loader = new three_module.TextureLoader();
		try {
			const loaded_texture = await new Promise<ThreeTexture>((resolve, reject) => {
				loader.load(
					src,
					(tex) => resolve(tex),
					undefined,
					(err) => reject(err),
				);
			});
			// Teardown already disposed this run's renderer; drop the texture too
			if (session.cancelled) {
				loaded_texture.dispose();
				return;
			}
			texture = loaded_texture;
		} catch (err) {
			if (session.cancelled) return;
			error_state = true;
			loading = false;
			onerror?.({
				error:
					err instanceof Error ? err : new DelightError('Failed to load panorama image'),
			});
			return;
		}

		texture.colorSpace = three_module.SRGBColorSpace;

		// Material
		material = new three_module.MeshBasicMaterial({
			map: texture,
			side: three_module.BackSide,
		});

		// Mesh
		sphere_mesh = new three_module.Mesh(geometry, material);
		scene.add(sphere_mesh);

		// Set initial view (this also draws the first frame)
		updateCameraRotation();

		// Set up visibility observer
		intersection_observer = new IntersectionObserver(
			(entries) => {
				// One callback can carry several entries for the panorama, oldest
				// first: a carousel slide mounted off screen and swiped into view
				// reports "hidden" then "visible" together. The newest one is the
				// truth; reading the first left it hidden and never drawing again.
				is_visible = entries.at(-1)?.isIntersecting ?? true;
				if (is_visible) requestRender();
			},
			{ threshold: 0.1 },
		);
		intersection_observer.observe(container);

		// Resize observer
		const resize_observer = new ResizeObserver(handleResize);
		resize_observer.observe(container);

		// Fullscreen listener
		document.addEventListener('fullscreenchange', handleFullscreenChange);

		// Gyroscope
		if (gyroscope) {
			enableGyroscope();
		}

		loading = false;
		loaded = true;
		onload?.();

		return () => {
			resize_observer.disconnect();
		};
	}

	/* ── Lifecycle ────────────────────────────────────────────── */

	$effect(() => {
		prefers_reduced_motion = checkReducedMotion();

		const mql = window.matchMedia('(prefers-reduced-motion: reduce)');
		const handler = () => {
			prefers_reduced_motion = mql.matches;
			requestRender();
		};
		mql.addEventListener('change', handler);

		return () => {
			mql.removeEventListener('change', handler);
		};
	});

	$effect(() => {
		has_webgl = checkWebGL();
		if (!has_webgl) {
			loading = false;
			return;
		}

		// Track canvas_el
		if (!canvas_el) return;

		let resize_cleanup: (() => void) | undefined;
		const session = { cancelled: false };

		untrack(() => {
			initialize(session).then((cleanup) => {
				if (session.cancelled) cleanup?.();
				else resize_cleanup = cleanup;
			});
		});

		return () => {
			// Cleanup — an initialize() still awaiting three or the texture sees
			// this flag when it resumes and stops before building anything
			session.cancelled = true;
			cancelAnimationFrame(animation_frame_id);
			animation_frame_id = 0;
			clearTimeout(auto_rotate_resume_timer);
			clearTimeout(viewchange_timer);
			viewchange_timer = undefined;
			if (fov_tween_raf) cancelAnimationFrame(fov_tween_raf);
			fov_tween_raf = 0;

			if (gyro_enabled) {
				window.removeEventListener('deviceorientation', handleDeviceOrientation);
			}

			document.removeEventListener('fullscreenchange', handleFullscreenChange);
			intersection_observer?.disconnect();
			resize_cleanup?.();

			// Dispose Three.js resources. forceContextLoss() frees the GL context
			// now instead of whenever the canvas is collected.
			renderer?.forceContextLoss();
			renderer?.dispose();
			geometry?.dispose();
			material?.dispose();
			texture?.dispose();

			renderer = undefined;
			scene = undefined;
			camera = undefined;
			sphere_mesh = undefined;
			texture = undefined;
			material = undefined;
			geometry = undefined;
			three = undefined;
			loaded = false;
		};
	});

	// React to src changes after initial load. Use untrack inside so this
	// effect only re-fires when src itself changes — without it, the read of
	// `loaded` after init becoming true would cause the effect to refire and
	// reload the same texture (visible as a second loading spinner flash).
	$effect(() => {
		void src;
		untrack(() => {
			if (!loaded || !three || !material) return;

			loading = true;
			error_state = false;

			const loader = new three!.TextureLoader();
			loader.load(
				src,
				(new_texture) => {
					new_texture.colorSpace = three!.SRGBColorSpace;
					texture?.dispose();
					texture = new_texture;
					material!.map = new_texture;
					material!.needsUpdate = true;
					requestRender();
					loading = false;
					onload?.();
				},
				undefined,
				(err) => {
					error_state = true;
					loading = false;
					onerror?.({
						error:
							err instanceof Error
								? err
								: new DelightError('Failed to load panorama image'),
					});
				},
			);
		});
	});

	// Auto-rotate settings and hotspot positions only show up in a new frame
	$effect(() => {
		void auto_rotate;
		void auto_rotate_speed;
		for (const hotspot of hotspots) {
			void hotspot.position.pitch;
			void hotspot.position.yaw;
		}
		untrack(() => requestRender());
	});

	// React to fov prop changes
	$effect(() => {
		void fov;
		if (!camera) return;
		current_fov = fov;
		camera.fov = current_fov;
		camera.updateProjectionMatrix();
		requestRender();
	});
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	{id}
	class={['panorama', class_name].filter(Boolean).join(' ')}
	class:dragging={is_dragging}
	class:fullscreen={is_fullscreen}
	bind:this={element}
	role="application"
	aria-label="360 degree panorama viewer"
	tabindex="0"
	onkeydown={handleKeyDown}>
	{#if !has_webgl}
		<!-- WebGL not supported fallback -->
		{#if fallback}
			<img src={fallback} alt="Panorama view" />
		{:else}
			<div class="fallback">
				<svg
					xmlns="http://www.w3.org/2000/svg"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="1.5"
					stroke-linecap="round"
					stroke-linejoin="round"
					aria-hidden="true">
					<circle cx="12" cy="12" r="10" />
					<path d="M2 12h20" />
					<path
						d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
				</svg>
				<span>360 view not supported</span>
			</div>
		{/if}
	{:else if error_state}
		<!-- Error state -->
		{#if fallback}
			<img src={fallback} alt="Panorama view" />
		{:else}
			<div class="fallback">
				<svg
					xmlns="http://www.w3.org/2000/svg"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="1.5"
					stroke-linecap="round"
					stroke-linejoin="round"
					aria-hidden="true">
					<circle cx="12" cy="12" r="10" />
					<line x1="12" y1="8" x2="12" y2="12" />
					<line x1="12" y1="16" x2="12.01" y2="16" />
				</svg>
				<span>Failed to load panorama</span>
			</div>
		{/if}
	{:else}
		<!-- Three.js canvas -->
		<canvas
			bind:this={canvas_el}
			onpointerdown={handlePointerDown}
			onpointermove={handlePointerMove}
			onpointerup={handlePointerUp}
			onpointercancel={handlePointerUp}
			ondblclick={handleDoubleClick}
			onwheel={handleWheel}
			ontouchstart={handleTouchStart}
			ontouchmove={handleTouchMove}
			ontouchend={handleTouchEnd}>
		</canvas>

		<!-- Loading overlay: kept mounted so we can fade it out after the
		     texture is in place, hiding the dark/empty WebGL canvas during load.
		     With `skeleton`, a shimmer overlay stands in for the spinner — the
		     canvas still mounts underneath so loading proceeds and dismisses it. -->
		{#if skeleton}
			<div class="skeleton" class:is-loaded={!loading && loaded}></div>
		{:else}
			<div class="loader" class:is-loaded={!loading && loaded}>
				<div class="spinner"></div>
			</div>
		{/if}

		<!-- Hotspots -->
		{#each hotspots as hotspot, i}
			{@const pos = hotspot_positions[i]}
			{#if pos?.visible}
				<button
					class="hotspot"
					class:intro={!revealed_hotspots.has(hotspot)}
					onanimationend={() => revealed_hotspots.add(hotspot)}
					style:left="{pos.x}px"
					style:top="{pos.y}px"
					type="button"
					title={hotspot.label}
					aria-label={hotspot.label ?? `Hotspot ${i + 1}`}
					onclick={() => onhotspotclick?.({ hotspot })}
					onpointerdown={handlePointerDown}
					onpointermove={handlePointerMove}
					onpointerup={handlePointerUp}
					onpointercancel={handlePointerUp}
					onwheel={handleWheel}
					ontouchstart={handleTouchStart}
					ontouchmove={handleTouchMove}
					ontouchend={handleTouchEnd}>
					<span class="marker" {@attach ripple({ centered: true, opacity: 0.25 })}>
						<svg
							xmlns="http://www.w3.org/2000/svg"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
							width="16"
							height="16"
							aria-hidden="true">
							<circle cx="12" cy="12" r="3" />
						</svg>
					</span>
					{#if hotspot.label}
						<span class="label">{hotspot.label}</span>
					{/if}
				</button>
			{/if}
		{/each}

		<!-- Controls -->
		{#if show_controls && !embedded && loaded}
			<div class="controls">
				<Button translucent icon size="0" tooltip="Zoom in" onclick={zoomIn}>
					<svg
						xmlns="http://www.w3.org/2000/svg"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						aria-hidden="true">
						<line x1="12" y1="5" x2="12" y2="19" />
						<line x1="5" y1="12" x2="19" y2="12" />
					</svg>
				</Button>
				<Button translucent icon size="0" tooltip="Zoom out" onclick={zoomOut}>
					<svg
						xmlns="http://www.w3.org/2000/svg"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						aria-hidden="true">
						<line x1="5" y1="12" x2="19" y2="12" />
					</svg>
				</Button>
				<Button
					translucent
					icon
					size="0"
					tooltip={is_fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
					onclick={toggleFullscreen}>
					{#if is_fullscreen}
						<svg
							xmlns="http://www.w3.org/2000/svg"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
							aria-hidden="true">
							<polyline points="4 14 8 14 8 18" />
							<polyline points="20 10 16 10 16 6" />
							<line x1="14" y1="10" x2="21" y2="3" />
							<line x1="3" y1="21" x2="10" y2="14" />
						</svg>
					{:else}
						<svg
							xmlns="http://www.w3.org/2000/svg"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
							aria-hidden="true">
							<polyline points="15 3 21 3 21 9" />
							<polyline points="9 21 3 21 3 15" />
							<line x1="21" y1="3" x2="14" y2="10" />
							<line x1="3" y1="21" x2="10" y2="14" />
						</svg>
					{/if}
				</Button>
			</div>
		{/if}
	{/if}
</div>

<style>
	.panorama {
		position: relative;
		width: 100%;
		aspect-ratio: 16 / 9;
		border-radius: var(--radius-md, 0.5rem);
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: calc(var(--radius-md, 0.5rem) * var(--squircle-ratio, 2));
		}
		overflow: hidden;
		background: light-dark(var(--color-surface, #f3f4f6), var(--color-surface, #1f2937));
		cursor: grab;
		outline: none;

		&:focus-visible {
			outline: 2px solid var(--focus-ring-color, var(--color-action, #3b82f6));
			outline-offset: 2px;
		}

		&.dragging {
			cursor: grabbing;
		}

		&.fullscreen {
			border-radius: 0;
			aspect-ratio: auto;
			width: 100%;
			height: 100%;
		}
	}

	canvas {
		display: block;
		width: 100%;
		height: 100%;
	}

	/* A vertical swipe scrolls the page past the panorama; sideways turns it, two fingers
	   zoom. Fullscreen, there is no page to scroll, and every direction turns it. */
	canvas,
	.hotspot {
		touch-action: pan-y;

		.panorama.fullscreen & {
			touch-action: none;
		}
	}

	/* ── Skeleton ─────────────────────────────────────────────── */

	.skeleton {
		position: absolute;
		inset: 0;
		overflow: hidden;
		/* Translucent skeleton tint over an opaque base — the WebGL canvas
		   underneath clears to black and must not show through. */
		background:
			linear-gradient(
				var(--skeleton-bg, rgb(from var(--color-text, #888) r g b / 0.1)),
				var(--skeleton-bg, rgb(from var(--color-text, #888) r g b / 0.1))
			),
			light-dark(var(--color-bg, #fff), var(--color-bg, #111));
		opacity: 1;
		transition:
			opacity 220ms ease,
			visibility 0s linear 0s;

		&.is-loaded {
			opacity: 0;
			visibility: hidden;
			pointer-events: none;
			transition:
				opacity 220ms ease,
				visibility 0s linear 220ms;
		}

		&::after {
			content: '';
			position: absolute;
			inset: 0;
			transform: translateX(-100%);
			background-image: linear-gradient(
				105deg,
				transparent 25%,
				var(--skeleton-sheen, rgb(from var(--color-text, #888) r g b / 0.12)) 50%,
				transparent 75%
			);
			animation: delight-skeleton-shimmer var(--skeleton-duration, 2.4s) ease-in-out
				infinite;
		}
	}

	@keyframes -global-delight-skeleton-shimmer {
		0% {
			transform: translateX(-100%);
		}
		55%,
		100% {
			transform: translateX(100%);
		}
	}

	/* ── Loading ──────────────────────────────────────────────── */

	/* Not `.loading`: that is the global utility in @delightstack/styles, which
	   would add its own spinner ring and dim this one. */
	.loader {
		position: absolute;
		inset: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		/* Opaque while loading so the empty WebGL canvas (which clears to
		   black) doesn't show through and make the panorama look "dark"
		   the first time it appears. */
		background: light-dark(var(--color-bg, #fff), var(--color-bg, #111));
		opacity: 1;
		transition:
			opacity 220ms ease,
			visibility 0s linear 0s;

		&.is-loaded {
			opacity: 0;
			visibility: hidden;
			pointer-events: none;
			transition:
				opacity 220ms ease,
				visibility 0s linear 220ms;
		}
	}

	.spinner {
		width: 32px;
		height: 32px;
		border: 3px solid var(--color-border, #d1d5db);
		border-top-color: var(--color-action, #3b82f6);
		border-radius: 50%;
		animation: spin 0.8s linear infinite;
	}

	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}

	/* ── Fallback ─────────────────────────────────────────────── */

	.fallback {
		position: absolute;
		inset: 0;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 0.75rem;
		background-color: var(--color-bg-muted, rgba(128, 128, 128, 0.1));
		color: var(--color-text-muted, rgba(128, 128, 128, 0.6));
		font-size: 14px;

		svg {
			width: 3rem;
			height: 3rem;
			opacity: 0.5;
		}
	}

	img {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}

	/* ── Controls ─────────────────────────────────────────────── */

	.controls {
		position: absolute;
		bottom: 1rem;
		right: 1rem;
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		z-index: 2;
		:global(.button) {
			--color-bg-active: rgb(0 0 0 / 0.55);
			--color-bg: rgb(0 0 0 / 0.35);
			--color-text: rgb(255 255 255 / 0.8);
			--color-text-active: rgb(255 255 255 / 1);
			--button-border: transparent;
			--button-border-active: transparent;
		}
	}

	/* ── Hotspots ─────────────────────────────────────────────── */

	.hotspot {
		position: absolute;
		transform: translate(-50%, -50%);
		cursor: pointer;
		z-index: 1;
		background: none;
		border: none;
		padding: 0;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 4px;

		&:focus-visible {
			outline: 2px solid var(--focus-ring-color, var(--color-action, #3b82f6));
			outline-offset: 4px;
			border-radius: var(--radius-full, 9999px);
		}

		.marker {
			width: 32px;
			height: 32px;
			border-radius: var(--radius-full, 9999px);
			background: var(--color-action, #3b82f6);
			color: var(--color-action-text, #fff);
			display: flex;
			align-items: center;
			justify-content: center;
			/* Holds the ripple (z-index -1) above its own fill */
			position: relative;
			isolation: isolate;
			transition: transform 0.15s ease;
		}

		/* One pulse the first time a hotspot shows, so it can be found on a
		   busy photo; a marker that kept pulsing would never let the eye rest. */
		&.intro .marker {
			animation: pulse 2s 1;
		}

		@media (hover: hover) {
			&:hover .marker {
				transform: scale(1.15);
			}
		}

		&:active .marker {
			transform: scale(0.95);
		}

		.label {
			font-size: 12px;
			font-weight: 500;
			color: var(--color-text, inherit);
			background: light-dark(
				color-mix(in oklch, var(--color-bg, #fff) 90%, transparent),
				color-mix(in oklch, var(--color-bg, #1f2937) 80%, transparent)
			);
			backdrop-filter: blur(4px);
			padding: 2px 8px;
			border-radius: var(--radius-sm, 0.25rem);
			@supports (corner-shape: squircle) {
				corner-shape: squircle;
				border-radius: calc(var(--radius-sm, 0.25rem) * var(--squircle-ratio, 2));
			}
			white-space: nowrap;
			pointer-events: none;
		}
	}

	@keyframes pulse {
		0%,
		100% {
			box-shadow: 0 0 0 0
				color-mix(in oklch, var(--color-action, #3b82f6) 40%, transparent);
		}
		50% {
			box-shadow: 0 0 0 8px
				color-mix(in oklch, var(--color-action, #3b82f6) 0%, transparent);
		}
	}

	/* ── Reduced motion ───────────────────────────────────────── */

	@media (prefers-reduced-motion: reduce) {
		.skeleton::after {
			animation: none;
		}

		.spinner {
			animation: none;
			border-top-color: var(--color-border, #d1d5db);
			opacity: 0.5;
		}

		.hotspot.intro .marker {
			animation: none;
		}
	}
</style>
