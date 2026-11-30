# frozen_string_literal: true

class Pinsweeper
  SIZE = 5
  PIN_COUNT = 5
  CELLS = (0...SIZE * SIZE).freeze
  BUTTON_ID = /\Apinsweeper:(\d{1,2})\z/

  def initialize
    @pins = nil
    @revealed = []
    @hit_pin = false
  end

  def reveal(cell)
    return if finished? || !CELLS.cover?(cell) || @revealed.include?(cell)

    next_board = dup
    next_board.reveal_cell(cell)
    next_board
  end

  def finished?
    @hit_pin || won?
  end

  def content
    return '📌 You uncovered a pin. Game over.' if @hit_pin
    return '🎉 You cleared all the safe squares!' if won?

    "Pinsweeper · #{PIN_COUNT} pins\nClick a square to reveal it."
  end

  def components
    view = Discordrb::Webhooks::View.new
    CELLS.each_slice(SIZE) do |cells|
      view.row do |row|
        cells.each do |cell|
          pin = finished? && @pins.include?(cell)
          revealed = @revealed.include?(cell)
          label = revealed ? nearby_pins(cell).to_s : '■'
          row.button(style: pin ? :danger : :secondary, label: pin ? '📌' : label,
                     custom_id: "pinsweeper:#{cell}", disabled: finished? || revealed)
        end
      end
    end
    view
  end

  protected

  def reveal_cell(cell)
    @pins ||= (CELLS.to_a - [cell]).sample(PIN_COUNT)
    if @pins.include?(cell)
      @hit_pin = true
      return
    end

    @revealed = @revealed.dup
    pending = [cell]
    until pending.empty?
      square = pending.pop
      next if @revealed.include?(square)

      @revealed << square
      pending.concat(neighbors(square)) if nearby_pins(square).zero?
    end
  end

  private

  def won?
    @revealed.size == CELLS.size - PIN_COUNT
  end

  def nearby_pins(cell)
    (neighbors(cell) & @pins).size
  end

  def neighbors(cell)
    row, column = cell.divmod(SIZE)
    CELLS.select do |other|
      other_row, other_column = other.divmod(SIZE)
      other != cell && (row - other_row).abs <= 1 && (column - other_column).abs <= 1
    end
  end
end
