# frozen_string_literal: true

class Pinsweeper
  SIZE = 5
  PIN_COUNT = 5
  CELLS = (0...SIZE * SIZE).freeze
  BUTTON_ID = /\Apinsweeper:(\d{1,2})\z/
  TITLE = '📌 🧹 **Pinsweeper**'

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

  def won?
    @revealed.size == CELLS.size - PIN_COUNT
  end

  def content(last_player_id: nil, expired: false)
    status = if expired
               'Time ran out. Game over.'
             elsif @hit_pin
               'A pin was uncovered. Game over.'
             elsif won?
               'All safe squares cleared!'
             else
               "#{PIN_COUNT} pins\nClick a square to reveal it."
             end
    participation = last_player_id ? "<@#{last_player_id}> took the last turn." : 'No turns taken yet.'
    "#{TITLE} · #{status}\n#{participation}"
  end

  def result(last_player_id:, safe_turns:, expired: false)
    outcome = if expired
                'Time ran out.'
              elsif won?
                "<@#{last_player_id}> won the board by clearing the last safe square!"
              else
                "<@#{last_player_id}> lost the board by uncovering a pin."
              end
    turns = safe_turns.sort_by { |id, count| [-count, id] }.map do |id, count|
      "<@#{id}> · #{count} #{count == 1 ? 'turn' : 'turns'}"
    end
    turns = ['No successful turns.'] if turns.empty?
    ["#{TITLE} · #{outcome}", '', '**Successful turns**', *turns].join("\n")
  end

  def components(disabled: false)
    view = Discordrb::Webhooks::View.new
    CELLS.each_slice(SIZE) do |cells|
      view.row do |row|
        cells.each do |cell|
          pin = finished? && @pins.include?(cell)
          revealed = @revealed.include?(cell)
          label = revealed ? nearby_pins(cell).to_s : '■'
          row.button(style: :secondary, label: pin ? '📌' : label,
                     custom_id: "pinsweeper:#{cell}", disabled: disabled || finished? || revealed)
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
