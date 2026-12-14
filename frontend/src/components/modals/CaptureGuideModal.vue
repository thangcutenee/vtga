<script setup>
import { useUiStore } from '../../stores/ui.js';
import BaseModal from '../common/BaseModal.vue';

const ui = useUiStore();

const GUIDE_STEPS = [
  {
    title: '1. Ảnh thông tin kiện tướng',
    body: 'Mở trang Hồ sơ cá nhân hiển thị rõ Avatar, Khung Rank / Dấu ấn truyền kỳ / Chiến Tướng Ấn và tổng số Tướng / Trang phục ở góc dưới phải.',
  },
  {
    title: '2. Ảnh trang phục',
    body: 'Vào Shop → Trang phục (hoặc chụp chi tiết từng trang phục). Hệ thống tự động nhận diện trang phục đã sở hữu và bỏ qua thẻ chưa sở hữu có giá Quân Huy.',
  },
  {
    title: '3. Ảnh tiến hóa chi tiết',
    body: 'Chụp trang Tiến Hóa hoặc chọn trực tiếp bậc I – V / Max ngay trong công cụ Sửa vị trí.',
  },
  {
    title: '4. Ảnh đạo cụ (Đá Quý, Thẻ Đổi Tên, Giấy Tuyệt Sắc)',
    body: 'Chụp túi đồ hoặc nhập trực tiếp số lượng Đá Quý, Thẻ Đổi Tên, Giấy Tuyệt Sắc ở phần Tùy chọn xử lý để gắn trực tiếp vào khung thông tin.',
  },
  {
    title: '5. Ảnh tỉ lệ thắng (Tướng ưa thích)',
    body: 'Mở mục Tướng yêu thích hiển thị rõ Trận – Tỷ lệ thắng – Lực chiến. Hệ thống tự động lọc giữ tướng đạt mức % đã cài (mặc định 50%).',
  },
  {
    title: '6. Ảnh TOP tướng & Màn nạp VIP',
    body: 'Vào Thông tin kiện tướng → Danh hiệu → Cao nhất lịch sử để chụp danh hiệu Top Tỉnh / Khu Vực / Việt Nam, hoặc chụp màn nạp Quân Huy để tự động lấy thẻ VIP.',
  },
];
</script>

<template>
  <BaseModal v-model:open="ui.captureGuideOpen" wide>
    <template #header>
      <h3 class="text-base font-bold text-primary flex items-center gap-2">
        <i class="fa-solid fa-camera"></i>
        <span>HƯỚNG DẪN CHỤP ẢNH THÔNG TIN</span>
      </h3>
    </template>

    <div class="space-y-2">
      <p class="hint-xs mb-3">
        <i class="fa-solid fa-mobile-screen-button fa-rotate-90 text-amber-500 mr-1"></i>
        <b>Lưu ý:</b> Ảnh chụp giữ nguyên màn hình ngang gốc từ điện thoại (hệ thống tự động chuẩn hóa mọi kích thước màn hình).
      </p>

      <div
        v-for="step in GUIDE_STEPS"
        :key="step.title"
        class="guide-modal-step"
      >
        <strong>{{ step.title }}</strong>
        <span>{{ step.body }}</span>
      </div>
    </div>

    <template #footer>
      <button
        type="button"
        class="btn-merge-gold min-h-[36px] px-4 text-xs"
        @click="ui.captureGuideOpen = false"
      >
        <i class="fa-solid fa-check"></i>
        <span>Đã hiểu</span>
      </button>
    </template>
  </BaseModal>
</template>
